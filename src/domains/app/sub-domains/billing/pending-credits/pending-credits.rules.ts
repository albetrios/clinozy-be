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

/** B24: change and delete only while nothing is settled. */
function assertNothingSettled(existing: BaseRecordRow): void {
  if (paiseOf(existing.settled_amount) > 0) {
    throw new ConflictError('errors:pendingCreditSettled').withReason('credit_settled');
  }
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
  const named =
    typeof credit.invoice_id === 'number'
      ? await invoicesRepository.findById(credit.invoice_id)
      : null;
  // A bill that moved to another contact meanwhile (B12) is not this credit's: a plain refund
  const isAnothers =
    typeof credit.contact_id === 'number' && named?.contact_id !== credit.contact_id;
  const invoice = isAnothers ? null : named;
  let creditNoteId: number | null = null;
  if (invoice) {
    await assertCreditNoteRefundable({ invoice, amount: body.amount });
    const creditNote = await creditNotesRepository.insert({
      organization_id: context.organizationId,
      invoice_id: invoice.id,
      amount: body.amount,
      reason: credit.reason,
      created_by_user_id: context.userId,
      updated_by_user_id: context.userId,
    });
    creditNoteId = creditNote.id;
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

/** `take` + money: money coming back to the clinic (B24). */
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
 * cannot write in (the receipt lands there — B4, D9), is a 409 `nothing_due`.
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
  await recordPayment({
    context,
    values: {
      kind: PAYMENT_KIND.RECEIPT,
      direction: PAYMENT_DIRECTION.RECEIVED,
      branch_id: invoice.branch_id as number,
      contact_id: credit.contact_id,
      invoice_id: invoice.id,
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
 *   note on the credit's invoice), a `money_back` receipt, or a receipt paid by `credit_amount` on
 *   one of the party's invoices — and the payment's write moves the settled amount and the status
 *   ({@link recordPayment}, B24). A page reads the contact's summary, the settlements and who
 *   recorded each credit (D81).
 * - **Failure modes:** `ValidationError` on `party_name`, `invoice_id`, `amount`, `method`,
 *   `branch_id`; `ForbiddenError` `missing_permission` (settling a `give` credit without
 *   `payment:delete`, D83 (1)); `ConflictError` `credit_settled`, `credit_of_return`, `credit_closed`, `nothing_due`,
 *   `more_than_paid`, `more_than_due`, `day_closed`.
 */
export function createPendingCreditsRules(): BaseRecordRules {
  return {
    prepareCreate: async (values) => {
      values.status = PENDING_CREDIT_STATUS.OPEN;
      await assertParty(values);
    },
    prepareUpdate: async (values, existing) => {
      assertNothingSettled(existing);
      await assertNotReturnCredit({ existing, changed: Object.keys(values) });
      await assertParty({ ...existing, ...values });
    },
    prepareRemove: async (existing) => {
      assertNothingSettled(existing);
      await assertNotReturnCredit({ existing, changed: null });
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
