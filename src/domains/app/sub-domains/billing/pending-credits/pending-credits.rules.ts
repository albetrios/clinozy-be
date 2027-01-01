import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { type BaseRecordRow, resolveRecordIds } from '@/domains/app/base-record.repository.js';
import type {
  BaseRecordActionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { attachBilledContacts } from '@/domains/app/sub-domains/billing/invoices/invoices.rules.js';
import { InvoicesRepository } from '@/domains/app/sub-domains/billing/invoices/invoices.repository.js';
import { invoices } from '@/domains/app/sub-domains/billing/invoices/invoices.schema.js';
import { InvoiceCreditNotesRepository } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.repository.js';
import { assertCreditNoteRefundable } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.rules.js';
import {
  PAYMENT_DIRECTION,
  PAYMENT_KIND,
} from '@/domains/app/sub-domains/billing/payments/payments.constants.js';
import {
  canWriteInBranch,
  createBranchWriteCheck,
  recordPayment,
  requirePaymentBranchId,
  splitsToColumns,
} from '@/domains/app/sub-domains/billing/payments/payments.ledger.js';
import {
  findRecordedByMemberships,
  PaymentsRepository,
} from '@/domains/app/sub-domains/billing/payments/payments.repository.js';
import {
  ConflictError,
  ForbiddenError,
  fieldValidationError,
  MISSING_PERMISSION_REASON,
} from '@/shared/errors/index.js';
import {
  creditNoteSessionsOf,
  moveCreditNoteSessions,
} from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.sessions.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import { paiseOf } from '@/shared/utils/validation/record-fields.util.js';
import {
  PENDING_CREDIT_DIRECTION,
  PENDING_CREDIT_SETTLE_METHOD,
  PENDING_CREDIT_STATUS,
} from './pending-credits.constants.js';
import { PendingCreditsRepository } from './pending-credits.repository.js';
import { SettlePendingCreditDto, type SettlePendingCreditInput } from './pending-credits.dto.js';
import { pending_credits } from './pending-credits.schema.js';
import { serverDate } from '@/shared/utils/infrastructure/server-clock.util.js';

const invoicesRepository = new InvoicesRepository();
const creditNotesRepository = new InvoiceCreditNotesRepository();
const paymentsRepository = new PaymentsRepository();
const pendingCreditsRepository = new PendingCreditsRepository();

/**
 * B23: a contact or a typed name — and an invoice it names is that contact's.
 */
async function assertParty(values: Readonly<Record<string, unknown>>): Promise<void> {
  if (typeof values.contact_id !== 'number' && typeof values.party_name !== 'string') {
    throw fieldValidationError({
      field: 'party_name',
      messageKey: 'errors:validation.pendingCreditPartyRequired',
    });
  }
  if (typeof values.invoice_id === 'number' && typeof values.contact_id === 'number') {
    const invoice = await invoicesRepository.findById(values.invoice_id);
    if (invoice?.contact_id !== values.contact_id) {
      throw fieldValidationError({
        field: 'invoice_id',
        messageKey: 'errors:validation.pendingCreditInvoiceOtherContact',
      });
    }
  }
}

/** MD33: what may change on the store credit a medical return left — its note and settle-by. */
const RETURN_CREDIT_EDITABLE: ReadonlySet<string> = new Set(['note', 'settle_by']);

/**
 * MD33: the store credit a medical return left is the return's — its amount, way, party and bill
 * stay as the return wrote them, and it is not deleted (only its note and settle-by change):
 * otherwise a second credit note for the same goods, or a credit larger than the goods returned.
 */
async function assertNotReturnCredit(options: {
  existing: BaseRecordRow;
  changed: readonly string[] | null;
}): Promise<void> {
  if (options.changed?.every((field) => RETURN_CREDIT_EDITABLE.has(field))) return;
  if (!(await pendingCreditsRepository.isReturnStoreCredit(options.existing.id))) return;
  throw new ConflictError('errors:pendingCreditOfReturn').withReason('credit_of_return');
}

/** Bug 151: the fields whose change makes a credit take from its advance afresh. */
const ADVANCE_SOURCE_FIELDS = ['source_payment_id', 'amount', 'contact_id', 'direction'] as const;

/**
 * Bug 151: whether a credit is the one an advance's use on a bill wrote (use-on-bill) — its use
 * payment owns it: the credit comes back only with that payment. Known by its link (B5c), never by
 * its reason text: a receipt, live or deleted, that settles this credit and draws from the advance
 * the credit names (`payments.advance_payment_id`) — only the use writes both, so a credit made by
 * hand with the same words is still a hand-made one.
 */
async function isAdvanceUseCredit(credit: BaseRecordRow): Promise<boolean> {
  if (typeof credit.source_payment_id !== 'number') return false;
  // The use pays its bill in a `credit` split — more than 0 on every row of it
  const drawn = await paymentsRepository.sumOver({
    organizationId: credit.organization_id as number,
    query: {
      limit: 0,
      equals: { pending_credit_id: credit.id, advance_payment_id: credit.source_payment_id },
      deletedRows: 'include',
    },
    column: 'credit_amount',
  });
  return drawn > 0;
}

/**
 * B5c (bug 151): money owed to the clinic (`take`) holds nothing of an advance — what is left of
 * one counts `give` credits only — so a `take` credit names none: a 400 on `source_payment_id`.
 */
function assertTakeNamesNoAdvance(credit: Readonly<Record<string, unknown>>): void {
  if (credit.direction !== PENDING_CREDIT_DIRECTION.TAKE) return;
  if (credit.source_payment_id === null || credit.source_payment_id === undefined) return;
  throw fieldValidationError({
    field: 'source_payment_id',
    messageKey: 'errors:validation.pendingCreditTakeNoAdvance',
  });
}

/**
 * Bug 151: a credit that names an advance (`source_payment_id`) — written by hand, changed, or
 * brought back — takes from it what a use on a bill takes: the source is a live advance (a receipt
 * with no bill, no credit it settles, paid in money, not reversed) of the credit's own contact,
 * and a `give` credit holds at most what is left of it (the credit's own hold counted back when it
 * already held it). A 409 `not_advance`, `other_contact` or `more_than_left`.
 *
 * @remarks
 * - **Algorithm:** the advance is read `FOR UPDATE` before what is left of it is summed, so a use
 *   on a bill or another credit from the same advance at the same moment runs after this one and
 *   sees what this one holds (payment row first, then the credit — the project order). On a change
 *   or a restore the credit row itself is already held by the write (the framework's lock); no
 *   write holds an advance and then waits for a credit drawn from it, so the two never wait in a
 *   circle.
 * - **Notes:** a `take` credit holds nothing of the advance (`advance_left` counts `give` credits
 *   only) and may not name one ({@link assertTakeNamesNoAdvance}); one written before that rule
 *   and brought back is checked for the advance and the contact, not the amount.
 */
async function assertAdvanceSource(options: {
  credit: Readonly<Record<string, unknown>>;
  existing?: BaseRecordRow;
}): Promise<void> {
  const { credit, existing } = options;
  if (typeof credit.source_payment_id !== 'number') return;
  const advance = await paymentsRepository.findById(credit.source_payment_id, { forUpdate: true });
  if (
    !(advance && PaymentsRepository.isAdvanceRow(advance)) ||
    (await paymentsRepository.hasLiveReversal(advance.id))
  ) {
    throw new ConflictError('errors:paymentNotAdvance').withReason('not_advance');
  }
  if (typeof credit.contact_id !== 'number' || credit.contact_id !== advance.contact_id) {
    throw new ConflictError('errors:pendingCreditAdvanceOtherContact').withReason('other_contact');
  }
  if (credit.direction !== PENDING_CREDIT_DIRECTION.GIVE) return;
  const ownHold =
    existing !== undefined &&
    existing.deleted_at == null &&
    existing.direction === PENDING_CREDIT_DIRECTION.GIVE &&
    existing.source_payment_id === advance.id
      ? paiseOf(existing.amount)
      : 0;
  const left =
    paiseOf(advance.amount) - paiseOf(await paymentsRepository.advanceUsed(advance.id)) + ownHold;
  if (paiseOf(credit.amount) > left) {
    throw new ConflictError('errors:paymentAdvanceMoreThanLeft').withReason('more_than_left');
  }
}

/** B24: change and delete only while nothing is settled. */
function assertNothingSettled(existing: BaseRecordRow): void {
  if (paiseOf(existing.settled_amount) > 0) {
    throw new ConflictError('errors:pendingCreditSettled').withReason('credit_settled');
  }
}

/**
 * The bill a pending credit names (B24, bugs 147, 150): a live invoice that is still the credit's
 * contact's — one that moved to another contact since (B12) is no longer this credit's; a typed
 * party's credit keeps the invoice it names. `forUpdate` takes it `FOR UPDATE`.
 */
async function namedInvoiceOf(options: {
  credit: BaseRecordRow;
  forUpdate?: boolean;
}): Promise<BaseRecordRow | null> {
  const { credit } = options;
  if (typeof credit.invoice_id !== 'number') return null;
  const named = await invoicesRepository.findById(
    credit.invoice_id,
    options.forUpdate ? { forUpdate: true } : undefined,
  );
  if (typeof credit.contact_id === 'number' && named?.contact_id !== credit.contact_id) return null;
  return named;
}

/**
 * Bug 147, B16: a credit note on the bill a credit names, for the part given back through another
 * bill — at most what that bill has paid (a 409 `more_than_paid`, the bill locked).
 */
async function writeNamedCreditNote(options: {
  credit: BaseRecordRow;
  invoice: BaseRecordRow;
  body: SettlePendingCreditInput;
  context: BaseRecordWriteContext;
}): Promise<number> {
  const { credit, invoice, body, context } = options;
  await assertCreditNoteRefundable({ invoice, amount: body.amount });
  // Bug 145: the package sessions that go with the money — kept on the note, moved with it
  const sessions = await creditNoteSessionsOf({
    cancel: body.cancel_sessions,
    invoiceId: invoice.id,
    context,
  });
  const creditNote = await creditNotesRepository.insert({
    organization_id: context.organizationId,
    invoice_id: invoice.id,
    amount: body.amount,
    reason: credit.reason,
    ...(sessions ?? {}),
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  await moveCreditNoteSessions({ creditNoteId: creditNote.id, sign: 1, context });
  return creditNote.id;
}

/**
 * Bug 145 (RC7): `cancel_sessions` goes with money given back on a named bill — a `give` credit
 * that names a live bill of its contact; otherwise a 400 on `cancel_sessions`.
 */
async function assertCancelSessionsAllowed(options: {
  credit: BaseRecordRow;
  body: SettlePendingCreditInput;
}): Promise<void> {
  const { credit, body } = options;
  if (body.cancel_sessions === undefined) return;
  if (credit.direction === PENDING_CREDIT_DIRECTION.GIVE && (await namedInvoiceOf({ credit }))) {
    return;
  }
  throw fieldValidationError({
    field: 'cancel_sessions',
    messageKey: 'errors:validation.cancelSessionsNeedsInvoice',
  });
}

/**
 * `give` + money: a refund — with a credit note when the credit names a live invoice (B24, B16);
 * one that moved to another contact since is no longer named.
 */
async function settleByRefund(options: {
  credit: BaseRecordRow;
  body: SettlePendingCreditInput;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { credit, body, context } = options;
  const branchId = await requirePaymentBranchId({
    branchPublicId: body.branch_id as string,
    field: 'branch_id',
    context,
  });
  const invoice = await namedInvoiceOf({ credit });
  let creditNoteId: number | null = null;
  if (invoice) {
    creditNoteId = await writeNamedCreditNote({ credit, invoice, body, context });
  }
  await recordPayment({
    context,
    values: {
      kind: PAYMENT_KIND.REFUND,
      direction: PAYMENT_DIRECTION.PAID,
      branch_id: branchId,
      contact_id: credit.contact_id,
      payee_name: typedPartyName(credit),
      invoice_id: invoice?.id ?? null,
      invoice_credit_note_id: creditNoteId,
      pending_credit_id: credit.id,
      paid_at: body.paid_at === undefined ? serverDate() : new Date(body.paid_at),
      ...splitsToColumns(body.splits ?? []),
    },
  });
}

/**
 * A typed party's name (no `contact_id`) for a money settlement's `payee_name`, so the ledger's
 * FROM / TO and its `q` keep who was paid or paid back; a contact's credit names nobody — the
 * contact does.
 */
function typedPartyName(credit: BaseRecordRow): string | null {
  return typeof credit.contact_id === 'number'
    ? null
    : ((credit.party_name as string | null) ?? null);
}

/**
 * Bug 150 (RC10): the bill a `take` names — a contact's or a typed party's (an insurer paying a
 * patient's bill) — locked, when money got back lands on it: a bill already paid is a 409
 * `invoice_paid`, more than its due a 409 `more_than_due` (the money is never taken twice); none
 * named — or a typed party's on a walk-in medical bill, with no contact for a receipt — is null.
 */
async function billTakenFor(options: {
  credit: BaseRecordRow;
  amount: number;
}): Promise<BaseRecordRow | null> {
  const { credit } = options;
  const invoice = await namedInvoiceOf({ credit, forUpdate: true });
  // A receipt needs a contact: a walk-in medical bill named by a typed party stays money back
  if (
    !invoice ||
    (typeof credit.contact_id !== 'number' && typeof invoice.contact_id !== 'number')
  ) {
    return null;
  }
  const due = paiseOf(invoice.due_amount);
  if (due <= 0) {
    throw new ConflictError('errors:pendingCreditInvoicePaid').withReason('invoice_paid');
  }
  if (paiseOf(options.amount) > due) {
    throw new ConflictError('errors:paymentMoreThanDue').withReason('more_than_due');
  }
  return invoice;
}

/**
 * `take` + money: money coming back to the clinic (B24) — on the bill the credit names, a receipt
 * on it (bug 150: the bill is paid, the credit got back) from the bill's own contact, a typed
 * party kept as its `payee_name` (the ledger shows who paid); else `money_back`.
 */
async function settleByMoneyBack(options: {
  credit: BaseRecordRow;
  body: SettlePendingCreditInput;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { credit, body, context } = options;
  const branchId = await requirePaymentBranchId({
    branchPublicId: body.branch_id as string,
    field: 'branch_id',
    context,
  });
  const invoice = await billTakenFor({ credit, amount: body.amount });
  if (invoice) {
    await recordPayment({
      context,
      values: {
        kind: PAYMENT_KIND.RECEIPT,
        direction: PAYMENT_DIRECTION.RECEIVED,
        branch_id: branchId,
        contact_id: (credit.contact_id as number | null) ?? invoice.contact_id,
        payee_name: typedPartyName(credit),
        invoice_id: invoice.id,
        pending_credit_id: credit.id,
        paid_at: body.paid_at === undefined ? serverDate() : new Date(body.paid_at),
        ...splitsToColumns(body.splits ?? []),
      },
    });
    return;
  }
  await recordPayment({
    context,
    values: {
      kind: PAYMENT_KIND.MONEY_BACK,
      direction: PAYMENT_DIRECTION.RECEIVED,
      branch_id: branchId,
      contact_id: credit.contact_id,
      payee_name: typedPartyName(credit),
      pending_credit_id: credit.id,
      paid_at: body.paid_at === undefined ? serverDate() : new Date(body.paid_at),
      ...splitsToColumns(body.splits ?? []),
    },
  });
}

/**
 * `give` + `use_on_bill`: a receipt on one of the party's invoices with a due, paid by the credit
 * (`credit_amount` — no cash moves, B24). Not the party's, nothing due, or at a branch the caller
 * cannot write in (the receipt lands there — B4, D9), is a 409 `nothing_due`. Bug 147: a credit
 * that names a bill gives that bill's money back — a credit note on it, carried by the receipt, so
 * the one payment moves both bills (and its delete, restore or reversal moves both back); at most
 * what that bill has paid (409 `more_than_paid`); used on that same bill, 409 `credit_own_invoice`
 * (RC8 — its due would drop with no money in).
 *
 * @remarks
 * - **Algorithm:** the credit is held first (the settle's row lock), then both bills are locked
 *   `FOR UPDATE` in id order before either is read for the checks. Every write that moves a
 *   settlement — its delete, restore, edit or reversal — takes the credit right after its payment
 *   row and before any bill (`lockPendingCreditOf` in the payments ledger), and every write that
 *   moves two bills locks them in id order — so no two of them wait in a circle, and a give-back on
 *   the named bill at the same moment runs after this one and finds nothing left. The named bill
 *   may be another branch's: nothing is paid there.
 */
async function settleOnBill(options: {
  credit: BaseRecordRow;
  body: SettlePendingCreditInput;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { credit, body, context } = options;
  const publicId = body.invoice_id as string;
  const ids = await resolveRecordIds({
    table: invoices,
    organizationId: context.organizationId,
    publicIds: [publicId],
  });
  const invoiceId = ids.get(publicId);
  const namedId = (await namedInvoiceOf({ credit }))?.id ?? null;
  if (invoiceId !== undefined && invoiceId === namedId) {
    throw new ConflictError('errors:pendingCreditOwnInvoice').withReason('credit_own_invoice');
  }
  if (invoiceId !== undefined && namedId !== null) {
    await paymentsRepository.lockInvoices([invoiceId, namedId]);
  }
  const invoice = invoiceId === undefined ? null : await invoicesRepository.findById(invoiceId);
  if (
    !invoice ||
    typeof credit.contact_id !== 'number' ||
    invoice.contact_id !== credit.contact_id ||
    paiseOf(invoice.due_amount) <= 0 ||
    !(await canWriteInBranch({ branchId: invoice.branch_id as number, context }))
  ) {
    throw new ConflictError('errors:pendingCreditNothingDue').withReason('nothing_due');
  }
  const named = namedId === null ? null : await namedInvoiceOf({ credit });
  const creditNoteId = named
    ? await writeNamedCreditNote({ credit, invoice: named, body, context })
    : null;
  await recordPayment({
    context,
    values: {
      kind: PAYMENT_KIND.RECEIPT,
      direction: PAYMENT_DIRECTION.RECEIVED,
      branch_id: invoice.branch_id as number,
      contact_id: credit.contact_id,
      invoice_id: invoice.id,
      invoice_credit_note_id: creditNoteId,
      pending_credit_id: credit.id,
      paid_at: serverDate(),
      ...splitsToColumns([{ mode: 'credit', amount: body.amount }]),
    },
  });
}

/**
 * D83 (1), D25: settling a `give` credit gives money back — a refund, or the credit used on a bill —
 * so it needs `payment:delete` (Owner, Admin, Accountant), else a 403 `missing_permission`; taking
 * money back (`take`) stays with `payment:create`.
 */
async function assertCanGiveBack(context: BaseRecordWriteContext): Promise<void> {
  if (await context.can(APP_PERMISSIONS.PAYMENT_DELETE)) return;
  throw new ForbiddenError('errors:refundNeedsPermission', {
    permission: APP_PERMISSIONS.PAYMENT_DELETE,
  }).withReason(MISSING_PERMISSION_REASON);
}

/**
 * B24: settles a part of a pending credit — up to what is left — as a payment pointing at it;
 * its settled amount and status follow in the same transaction. A `give` credit's settlement is a
 * refund's — `payment:delete` (D83 (1)).
 */
async function settlePendingCredit(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing, context } = input;
  const body = parseWithSchema({ schema: SettlePendingCreditDto, data: input.input });
  const give = existing.direction === PENDING_CREDIT_DIRECTION.GIVE;
  if (give) await assertCanGiveBack(context);
  if (existing.status !== PENDING_CREDIT_STATUS.OPEN) {
    throw new ConflictError('errors:pendingCreditClosed').withReason('credit_closed');
  }
  if (paiseOf(body.amount) > paiseOf(existing.amount) - paiseOf(existing.settled_amount)) {
    throw fieldValidationError({
      field: 'amount',
      messageKey: 'errors:validation.pendingCreditAmountMoreThanLeft',
    });
  }
  await assertCancelSessionsAllowed({ credit: existing, body });
  if (body.method === PENDING_CREDIT_SETTLE_METHOD.USE_ON_BILL) {
    if (!give) {
      throw fieldValidationError({
        field: 'method',
        messageKey: 'errors:validation.pendingCreditUseOnBillGiveOnly',
      });
    }
    await settleOnBill({ credit: existing, body, context });
  } else if (give) {
    await settleByRefund({ credit: existing, body, context });
  } else {
    await settleByMoneyBack({ credit: existing, body, context });
  }
  return (await input.repository.findById(existing.id)) ?? existing;
}

/**
 * Writes a pending credit another write makes in its transaction — a medical return kept as store
 * credit (MD33): `give` (the clinic owes it) to the contact, open, numbered by the record counter;
 * no invoice, so giving it back is a plain refund (the return's credit note already lowered the
 * bill) and using it on a bill is the usual receipt paid by `credit`.
 *
 * @remarks
 * - **Notes:** no payment is written — nothing is settled yet (B24).
 */
export async function recordStoreCredit(options: {
  context: BaseRecordWriteContext;
  contactId: number;
  amount: number;
  reason: string;
  note: string | null;
}): Promise<BaseRecordRow> {
  const { context } = options;
  return pendingCreditsRepository.insert({
    organization_id: context.organizationId,
    direction: PENDING_CREDIT_DIRECTION.GIVE,
    contact_id: options.contactId,
    amount: options.amount.toFixed(2),
    status: PENDING_CREDIT_STATUS.OPEN,
    reason: options.reason,
    note: options.note,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
}

/**
 * DC26: what of a credit's give-back the reader can undo — its refunds on a day still open, at a
 * branch they may write in ({@link canWriteInBranch}), when they hold `payment:delete`: exactly
 * what `DELETE /payments/{payment_id}` would let them delete. The permission and the reader's
 * branches are read once per page, and only when a credit has money given back on an open day.
 */
function createUndoableReader(
  context: BaseRecordWriteContext,
): (openDayGivenBackPaise: ReadonlyMap<number, number>) => Promise<number> {
  const canWrite = createBranchWriteCheck(context);
  let canDelete: Promise<boolean> | undefined;
  return async (openDayGivenBackPaise) => {
    if (openDayGivenBackPaise.size === 0) return 0;
    canDelete ??= context.can(APP_PERMISSIONS.PAYMENT_DELETE);
    if (!(await canDelete)) return 0;
    let paise = 0;
    for (const [branchId, amount] of openDayGivenBackPaise) {
      if (await canWrite(branchId)) paise += amount;
    }
    return paise;
  };
}

/**
 * The pending-credit rules (launch ROUTE #136, routes-final 8.D): who it is with, what a change or
 * a delete may do, the settlement, and what a page reads.
 *
 * @remarks
 * - **Algorithm:** a contact or a typed name (B23); a change or a delete only while nothing is
 *   settled, and on a medical return's store credit only its note and settle-by change (MD33). The settle action writes one payment pointing at the credit — a refund (with a credit
 *   note on the credit's invoice), a receipt on the bill a `take` names or else `money_back`
 *   (bug 150), or a receipt paid by `credit_amount` on one of the party's invoices that carries a
 *   credit note on the bill the credit names (bug 147) — and the payment's write moves the settled amount and the status.
 *   Money given back on a named bill may cancel a package's sessions (`cancel_sessions`, bug 145):
 *   the credit note keeps them and the package loses them in the same transaction
 *   ({@link recordPayment}, B24). A page reads the contact's summary, the settlements and who
 *   recorded each credit (D81).
 * - **Failure modes:** `ValidationError` on `party_name`, `invoice_id`, `amount`, `method`,
 *   `branch_id`, `source_payment_id` (a `take` credit naming an advance, B5c); `ForbiddenError` `missing_permission` (settling a `give` credit without
 *   `payment:delete`, D83 (1)); `ConflictError` `credit_settled`, `credit_of_return`, `credit_closed`, `nothing_due`,
 *   `credit_own_invoice`, `invoice_paid`, `more_than_paid`, `more_than_due`, `day_closed`,
 *   `sessions_in_use`, `not_advance`, `other_contact`, `more_than_left` (a credit from an advance —
 *   written, changed or restored — bug 151), `advance_use_credit` (an advance's use credit restored
 *   on its own); `ValidationError` on `cancel_sessions` (no named bill, a `take`) and
 *   `cancel_sessions.patient_offering_id` (a package another bill sold).
 */
export function createPendingCreditsRules(): BaseRecordRules {
  return {
    prepareCreate: async (values) => {
      values.status = PENDING_CREDIT_STATUS.OPEN;
      await assertParty(values);
      assertTakeNamesNoAdvance(values);
      await assertAdvanceSource({ credit: values });
    },
    prepareUpdate: async (values, existing) => {
      assertNothingSettled(existing);
      await assertNotReturnCredit({ existing, changed: Object.keys(values) });
      await assertParty({ ...existing, ...values });
      if (ADVANCE_SOURCE_FIELDS.some((field) => field in values)) {
        assertTakeNamesNoAdvance({ ...existing, ...values });
        await assertAdvanceSource({ credit: { ...existing, ...values }, existing });
      }
    },
    prepareRemove: async (existing) => {
      assertNothingSettled(existing);
      await assertNotReturnCredit({ existing, changed: null });
    },
    // Bug 151: an advance's use credit comes back only with its use; one from an advance by hand
    // takes from the advance again — never more than is left of it
    prepareRestore: async (deleted) => {
      if (await isAdvanceUseCredit(deleted)) {
        throw new ConflictError('errors:pendingCreditAdvanceUse').withReason('advance_use_credit');
      }
      await assertAdvanceSource({ credit: deleted });
    },
    actions: { settle: settlePendingCredit },
    decorate: async (outputs, context) => {
      const idsByPublicId = await resolveRecordIds({
        table: pending_credits,
        organizationId: context.organizationId,
        publicIds: outputs.map((output) => String(output.id)),
      });
      const ids = [...idsByPublicId.values()];
      const settlements = await paymentsRepository.findSettlements(ids, context.organizationId);
      const undoablePaise = createUndoableReader(context);
      const recordedBy = await findRecordedByMemberships({
        table: pending_credits,
        ids,
        organizationId: context.organizationId,
      });
      for (const output of outputs) {
        const id = idsByPublicId.get(String(output.id));
        const settled = id === undefined ? undefined : settlements.get(id);
        output.payment_ids = settled?.paymentIds ?? [];
        output.given_back_amount = (settled?.givenBackPaise ?? 0) / 100;
        output.undoable_given_back_amount =
          settled === undefined ? 0 : (await undoablePaise(settled.openDayGivenBackPaise)) / 100;
        output.created_by_membership_id = id === undefined ? null : (recordedBy.get(id) ?? null);
      }
      await attachBilledContacts({ outputs, organizationId: context.organizationId });
    },
  };
}
