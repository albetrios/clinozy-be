import {
  type BaseRecordRow,
  findMembershipIdOfUser,
  resolveRecordIds,
  resolveRecordPublicIds,
} from '@/domains/app/base-record.repository.js';
import { requireConfirmedUploads } from '@/domains/app/base-record.service.js';
import type {
  BaseRecordActionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { contacts } from '@/domains/app/sub-domains/contacts/contacts.schema.js';
import { attachBilledContacts } from '@/domains/app/sub-domains/billing/invoices/invoices.rules.js';
import { invoices } from '@/domains/app/sub-domains/billing/invoices/invoices.schema.js';
import { stock_purchases } from '@/domains/app/sub-domains/stock/stock-purchases/stock-purchases.schema.js';
import { medical_purchase_orders } from '@/domains/app/sub-domains/medical/medical-purchase-orders/medical-purchase-orders.schema.js';
import { InvoicesRepository } from '@/domains/app/sub-domains/billing/invoices/invoices.repository.js';
import { InvoiceCreditNotesRepository } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.repository.js';
import { assertCreditNoteRefundable } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.rules.js';
import { moveCreditNoteSessions } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.sessions.js';
import { PendingCreditsRepository } from '@/domains/app/sub-domains/billing/pending-credits/pending-credits.repository.js';
import {
  PENDING_CREDIT_DIRECTION,
  PENDING_CREDIT_STATUS,
} from '@/domains/app/sub-domains/billing/pending-credits/pending-credits.constants.js';
import { DAY_CLOSE_STATUS } from '@/domains/app/sub-domains/billing/day-closes/day-closes.constants.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import { paiseOf, toInstant } from '@/shared/utils/validation/record-fields.util.js';
import {
  PAYMENT_CREATE_KIND_VALUES,
  PAYMENT_DIRECTION,
  PAYMENT_EDIT_RECORDED_FIELDS,
  PAYMENT_KIND,
  PAYMENT_PAYEE_KIND_VALUES,
  PAYMENT_RECEIVED_KIND_VALUES,
  SUPPLIER_BILL_PURCHASE_FIELDS,
  ADVANCE_USE_CREDIT_REASON,
} from './payments.constants.js';
import { ReversePaymentDto, UseAdvanceOnBillDto } from './payments.dto.js';
import {
  applyInvoicePaid,
  applyPaymentEffects,
  applyPurchasePaid,
  assertMoneyBranch,
  assertPaymentDayOpen,
  canWriteInBranch,
  columnsToSplits,
  creditNoteInvoiceIdOf,
  invoiceEffect,
  lockPendingCreditOf,
  organizationDayOf,
  type PaymentSplit,
  purchaseEffect,
  recordPayment,
  recordReversal,
  scaleInvoiceMove,
  splitsToColumns,
  writePaymentActivity,
} from './payments.ledger.js';
import { payments } from './payments.schema.js';
import { findRecordedByMemberships, PaymentsRepository } from './payments.repository.js';
import { serializePaymentEdit } from './payments.serializer.js';
import { serverDate } from '@/shared/utils/infrastructure/server-clock.util.js';

const invoicesRepository = new InvoicesRepository();
const creditNotesRepository = new InvoiceCreditNotesRepository();
const pendingCreditsRepository = new PendingCreditsRepository();

/** The direction a kind fixes (B17). */
function directionOf(kind: string): string {
  return (PAYMENT_RECEIVED_KIND_VALUES as readonly string[]).includes(kind)
    ? PAYMENT_DIRECTION.RECEIVED
    : PAYMENT_DIRECTION.PAID;
}

/** Whether the money and links of a payment are another write's (a refund, a reversal, a settlement). */
function isFixedMoney(row: Readonly<Record<string, unknown>>): boolean {
  return (
    row.kind === PAYMENT_KIND.REFUND ||
    row.kind === PAYMENT_KIND.REVERSAL ||
    typeof row.pending_credit_id === 'number'
  );
}

/** B17: an invoice only on a receipt, and the receipt's contact the invoice's. */
async function assertInvoiceOfReceipt({
  kind,
  values,
}: {
  kind: string;
  values: Readonly<Record<string, unknown>>;
}): Promise<void> {
  if (typeof values.invoice_id !== 'number') return;
  if (kind !== PAYMENT_KIND.RECEIPT) {
    throw fieldValidationError({
      field: 'invoice_id',
      messageKey: 'errors:validation.paymentInvoiceOnlyReceipt',
    });
  }
  // Locked: an invoice deleted meanwhile waits for this receipt (and then refuses), never under it.
  const invoice = await invoicesRepository.findById(values.invoice_id, { forUpdate: true });
  if (invoice?.contact_id !== values.contact_id) {
    throw fieldValidationError({
      field: 'contact_id',
      messageKey: 'errors:validation.paymentContactNotInvoices',
    });
  }
}

/** A purchase (a medical purchase order or a stock purchase) only on a supplier bill — and one of them. */
function assertSupplierBillPurchase({
  kind,
  values,
}: {
  kind: string;
  values: Readonly<Record<string, unknown>>;
}): void {
  for (const field of SUPPLIER_BILL_PURCHASE_FIELDS) {
    if (typeof values[field] === 'number' && kind !== PAYMENT_KIND.SUPPLIER_BILL) {
      throw fieldValidationError({
        field,
        messageKey: 'errors:validation.paymentPurchaseOnlySupplierBill',
      });
    }
  }
  if (SUPPLIER_BILL_PURCHASE_FIELDS.every((field) => typeof values[field] === 'number')) {
    throw fieldValidationError({
      field: 'medical_purchase_order_id',
      messageKey: 'errors:validation.paymentOnePurchase',
    });
  }
}

/**
 * B17, B19: the fields a kind needs — a receipt's contact (the invoice's, when it names one), an
 * invoice only on a receipt, the payee of an expense or a supplier bill, an expense's category.
 */
async function assertKindFields(values: Readonly<Record<string, unknown>>): Promise<void> {
  const kind = String(values.kind);
  if (!(PAYMENT_CREATE_KIND_VALUES as readonly string[]).includes(kind)) return;
  if (kind === PAYMENT_KIND.RECEIPT && typeof values.contact_id !== 'number') {
    throw fieldValidationError({
      field: 'contact_id',
      messageKey: 'errors:validation.paymentContactRequired',
    });
  }
  await assertInvoiceOfReceipt({ kind, values });
  assertSupplierBillPurchase({ kind, values });
  if (
    (PAYMENT_PAYEE_KIND_VALUES as readonly string[]).includes(kind) &&
    typeof values.payee_name !== 'string'
  ) {
    throw fieldValidationError({
      field: 'payee_name',
      messageKey: 'errors:validation.paymentPayeeRequired',
    });
  }
  if ((kind === PAYMENT_KIND.EXPENSE) !== (typeof values.expense_category === 'string')) {
    throw fieldValidationError({
      field: 'expense_category',
      messageKey:
        kind === PAYMENT_KIND.EXPENSE
          ? 'errors:validation.paymentExpenseCategoryRequired'
          : 'errors:validation.paymentExpenseCategoryOnlyExpense',
    });
  }
}

/**
 * B18 on a change: the splits as columns — `credit` only on a pending credit's payment, and the
 * money of a refund, a reversal or a settlement kept (only its modes may move).
 */
function applySplits({
  values,
  existing,
}: {
  values: Record<string, unknown>;
  existing: BaseRecordRow;
}): void {
  if (!('splits' in values)) return;
  const columns = splitsToColumns(values.splits as PaymentSplit[]);
  delete values.splits;
  if (columns.credit_amount > 0 && typeof existing.pending_credit_id !== 'number') {
    throw fieldValidationError({
      field: 'splits',
      messageKey: 'errors:validation.paymentCreditOutsidePendingCredit',
    });
  }
  if (
    isFixedMoney(existing) &&
    (paiseOf(columns.amount) !== paiseOf(existing.amount) ||
      paiseOf(columns.credit_amount) !== paiseOf(existing.credit_amount))
  ) {
    throw fieldValidationError({
      field: 'splits',
      messageKey: 'errors:validation.paymentAmountFixed',
    });
  }
  Object.assign(values, columns);
}

/** A refund's, reversal's or settlement's contact, invoice and purchase stay as their write set them. */
function assertLinksKept({
  values,
  existing,
}: {
  values: Readonly<Record<string, unknown>>;
  existing: BaseRecordRow;
}): void {
  if (!isFixedMoney(existing)) return;
  for (const field of ['contact_id', 'invoice_id', ...SUPPLIER_BILL_PURCHASE_FIELDS] as const) {
    if (field in values && values[field] !== existing[field]) {
      throw fieldValidationError({
        field,
        messageKey: 'errors:validation.paymentLinkFixed',
      });
    }
  }
}

/** The payment a reversal undoes (none for any other payment). */
async function reversedOf({
  repository,
  row,
}: {
  repository: PaymentsRepository;
  row: Readonly<Record<string, unknown>>;
}): Promise<BaseRecordRow | undefined> {
  if (typeof row.reverses_payment_id !== 'number') return undefined;
  return (await repository.findById(row.reverses_payment_id)) ?? undefined;
}

/**
 * Bug 1 (fix-lane-one-edge-cases LO4): a payment a live reversal undoes is locked — its reversal
 * already took its money off, so a change or a delete would count it twice. Delete the reversal
 * first; a 409 `already_reversed` until then.
 */
async function assertNotReversed({
  repository,
  payment,
}: {
  repository: PaymentsRepository;
  payment: BaseRecordRow;
}): Promise<void> {
  if ((await repository.findReversals([payment.id])).has(payment.id)) {
    throw new ConflictError('errors:paymentUndoneLocked').withReason('already_reversed');
  }
}

/**
 * RC9 (bug 148): a medicine return's refund counts exactly while its return is live — so the refund
 * alone is never deleted, reversed or restored, nor its reversal deleted or restored, against its
 * return: a 409 `refund_of_return` ("Undo return" on the sale moves both). `counts` is whether the
 * refund's money counts once this write is done. A plain refund (no return) is not touched.
 */
async function assertRefundFollowsReturn(options: {
  repository: PaymentsRepository;
  payment: BaseRecordRow;
  counts: boolean;
}): Promise<void> {
  const { repository, payment } = options;
  const refund =
    payment.kind === PAYMENT_KIND.REVERSAL && typeof payment.reverses_payment_id === 'number'
      ? await repository.findById(payment.reverses_payment_id, { includeDeleted: true })
      : payment;
  if (refund?.kind !== PAYMENT_KIND.REFUND || typeof refund.invoice_credit_note_id !== 'number') {
    return;
  }
  const returned = await repository.findReturnOfCreditNote(refund.invoice_credit_note_id);
  if (returned && options.counts === returned.isUndone) {
    throw new ConflictError('errors:paymentRefundOfReturn').withReason('refund_of_return');
  }
}

/**
 * Bug 147 on money coming back: a restored refund or credit used on another bill gives its note's
 * bill money back again — at most what that bill has paid, less what its live store-credit notes
 * hold (MD33: a store-credit return written meanwhile), as a new credit note would be; a 409
 * `more_than_paid` otherwise.
 */
async function assertNoteStillRefundable({
  repository,
  payment,
}: {
  repository: PaymentsRepository;
  payment: BaseRecordRow;
}): Promise<void> {
  if (typeof payment.invoice_credit_note_id !== 'number') return;
  const invoiceId = await repository.findInvoiceIdOfCreditNote(payment.invoice_credit_note_id);
  const invoice = invoiceId === null ? null : await invoicesRepository.findById(invoiceId);
  if (!invoice) return;
  await assertCreditNoteRefundable({ invoice, amount: payment.amount });
}

/** The 409 of money that can no longer go back where it was (LO5, LO6). */
function paymentRestoreConflict(messageKey: string): ConflictError {
  return new ConflictError(messageKey).withReason('record_restore_conflict');
}

/** Whether an invoice is still the payment's contact's — or, for a typed party, its credit's. */
async function isStillPayers({
  payment,
  invoice,
}: {
  payment: BaseRecordRow;
  invoice: BaseRecordRow;
}): Promise<boolean> {
  if (typeof payment.contact_id === 'number') return invoice.contact_id === payment.contact_id;
  if (typeof payment.pending_credit_id !== 'number') return true;
  const credit = await pendingCreditsRepository.findById(payment.pending_credit_id);
  return credit?.invoice_id === invoice.id;
}

/**
 * B17 on money coming back (LO6): the invoice it lands on is live and still its contact's — an
 * unpaid invoice may have moved to another patient meanwhile (B12). A typed party's refund names no
 * contact: its pending credit still naming the invoice says the same (a move clears it, B23).
 */
async function assertInvoiceStillPayers(payment: BaseRecordRow): Promise<void> {
  if (typeof payment.invoice_id !== 'number') return;
  const invoice = await invoicesRepository.findById(payment.invoice_id, { forUpdate: true });
  if (!(invoice && (await isStillPayers({ payment, invoice })))) {
    throw paymentRestoreConflict('errors:paymentInvoiceMoved');
  }
}

/**
 * Bug 147 on money coming back: a credit used on another bill gives its own bill's money back too,
 * so restoring that receipt (or deleting its reversal) needs that bill live and still the payment's
 * contact's — a 409 `record_restore_conflict` otherwise. Both bills are locked first, in id order,
 * as every write that moves two bills does.
 */
async function assertNoteInvoiceStillPayers(options: {
  repository: PaymentsRepository;
  payment: BaseRecordRow;
}): Promise<void> {
  const { repository, payment } = options;
  const reversed = await reversedOf({ repository, row: payment });
  const noteInvoiceId = await creditNoteInvoiceIdOf({ row: payment, reversed });
  if (noteInvoiceId === null) return;
  await repository.lockInvoices(
    typeof payment.invoice_id === 'number' ? [payment.invoice_id, noteInvoiceId] : [noteInvoiceId],
  );
  const invoice = await invoicesRepository.findById(noteInvoiceId);
  if (!(invoice && (await isStillPayers({ payment, invoice })))) {
    throw paymentRestoreConflict('errors:paymentInvoiceMoved');
  }
}

/** What a payment and its reversal must share to cancel out: the money and what it points at. */
const REVERSED_FIELDS = [
  'contact_id',
  'invoice_id',
  'pending_credit_id',
  ...SUPPLIER_BILL_PURCHASE_FIELDS,
] as const;

/**
 * LO5: a reversal comes back only onto the payment it undid — live, with the same money and links,
 * and not reversed again since (RC12: one live reversal — a 409 `already_reversed`).
 */
async function assertReversalStillFits({
  repository,
  reversal,
}: {
  repository: PaymentsRepository;
  reversal: BaseRecordRow;
}): Promise<void> {
  if (typeof reversal.reverses_payment_id !== 'number') return;
  const payment = await repository.findById(reversal.reverses_payment_id, { forUpdate: true });
  if (
    !payment ||
    paiseOf(payment.amount) !== paiseOf(reversal.amount) ||
    REVERSED_FIELDS.some((field) => payment[field] !== reversal[field])
  ) {
    throw paymentRestoreConflict('errors:paymentReversalOutdated');
  }
  if (await repository.hasLiveReversal(payment.id)) {
    throw new ConflictError('errors:paymentReversedAgain').withReason('already_reversed');
  }
}

/** The referenced fields a change records as public ids, with the table each names. */
const RECORDED_REFERENCES = {
  contact_id: contacts,
  invoice_id: invoices,
  stock_purchase_id: stock_purchases,
  medical_purchase_order_id: medical_purchase_orders,
} as const;

/** A referenced field a change records. */
type RecordedReference = keyof typeof RECORDED_REFERENCES;

/** The recorded value of one field — splits as `[{ mode, amount }]`, references as public ids. */
function recordedValue({
  row,
  field,
  publicIds,
}: {
  row: BaseRecordRow;
  field: (typeof PAYMENT_EDIT_RECORDED_FIELDS)[number];
  publicIds: ReadonlyMap<RecordedReference, Map<number, string>>;
}): unknown {
  if (field === 'splits') return columnsToSplits(row);
  if (field === 'paid_at') return toInstant(row.paid_at);
  if (field in RECORDED_REFERENCES) {
    const id = row[field];
    return typeof id === 'number'
      ? (publicIds.get(field as RecordedReference)?.get(id) ?? null)
      : null;
  }
  return row[field] ?? null;
}

/** B20: records what a change changed — the changed fields only, before → after. */
async function recordEdit(options: {
  repository: PaymentsRepository;
  before: BaseRecordRow;
  after: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { before, after, context } = options;
  const publicIds = new Map<RecordedReference, Map<number, string>>();
  for (const [field, table] of Object.entries(RECORDED_REFERENCES)) {
    const ids = [before[field], after[field]].filter(
      (value): value is number => typeof value === 'number',
    );
    publicIds.set(field as RecordedReference, await resolveRecordPublicIds({ table, ids }));
  }
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of PAYMENT_EDIT_RECORDED_FIELDS) {
    const from = recordedValue({ row: before, field, publicIds });
    const to = recordedValue({ row: after, field, publicIds });
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  if (Object.keys(changes).length === 0) return;
  await options.repository.insertEdit({
    organizationId: context.organizationId,
    paymentId: after.id,
    changes,
    authorMembershipId: await findMembershipIdOfUser({
      organizationId: context.organizationId,
      userId: context.userId,
    }),
    userId: context.userId,
  });
}

/**
 * B20, B21, B16: a change moves the invoice's paid and refunded amounts by the difference — one
 * move on the same invoice, or out of the old one and into the new one.
 */
async function moveInvoiceMoney(options: {
  before: BaseRecordRow;
  after: BaseRecordRow;
  reversed: BaseRecordRow | undefined;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { before, after, reversed, context } = options;
  const was = invoiceEffect({ row: before, reversed });
  const now = invoiceEffect({ row: after, reversed });
  if (before.invoice_id === after.invoice_id) {
    await applyInvoicePaid({
      context,
      invoiceId: after.invoice_id,
      move: scaleInvoiceMove({ move: now, minus: was }),
    });
    return;
  }
  await applyInvoicePaid({
    context,
    invoiceId: before.invoice_id,
    move: scaleInvoiceMove({ move: was, factor: -1 }),
  });
  await applyInvoicePaid({ context, invoiceId: after.invoice_id, move: now });
}

/**
 * B20, B21, S11, MD7: a change moves the invoice's and the purchase's paid amount by the
 * difference — one delta on the same record, or out of the old one and into the new one.
 */
async function moveLinkedPaid(options: {
  before: BaseRecordRow;
  after: BaseRecordRow;
  reversed: BaseRecordRow | undefined;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { before, after, reversed, context } = options;
  await moveInvoiceMoney(options);
  const links = [
    ...SUPPLIER_BILL_PURCHASE_FIELDS.map((field) => ({
      field,
      effect: ({
        row,
        reversed: reversedRow,
      }: {
        row: Readonly<Record<string, unknown>>;
        reversed?: BaseRecordRow | undefined;
      }) => purchaseEffect({ row, field, reversed: reversedRow }),
      // An edit moves an existing payment's money: the credits that took its room go back (RC18)
      apply: (id: unknown, delta: number) =>
        applyPurchasePaid({ context, field, purchaseId: id, delta, releaseCredits: true }),
    })),
  ];
  for (const link of links) {
    const was = link.effect({ row: before, reversed });
    const now = link.effect({ row: after, reversed });
    if (before[link.field] === after[link.field]) {
      await link.apply(after[link.field], now - was);
      continue;
    }
    await link.apply(before[link.field], -was);
    await link.apply(after[link.field], now);
  }
}

/**
 * B21: undoes a settled payment — a `reversal` entry on an open day, opposite to it, pointing at
 * it, with the same splits and links; the reason is its note. One live reversal at a time: once it
 * is deleted the payment may be reversed again (RC12). The payment is locked (the action's row
 * lock), so two reverses at once run one after the other — the second a 409 `already_reversed`.
 */
async function reversePayment(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing, context } = input;
  const body = parseWithSchema({ schema: ReversePaymentDto, data: input.input });
  const repository = input.repository as PaymentsRepository;
  // The settled credit right after the payment row, before any bill (the order a settle takes)
  await lockPendingCreditOf(existing);
  await assertRefundFollowsReturn({ repository, payment: existing, counts: false });
  await assertAdvanceUnused({ repository, payment: existing });
  if (existing.kind === PAYMENT_KIND.REVERSAL || (await repository.hasLiveReversal(existing.id))) {
    throw new ConflictError('errors:paymentAlreadyReversed').withReason('already_reversed');
  }
  const branchId = existing.branch_id as number;
  const paidAt = body.paid_at === undefined ? serverDate() : new Date(body.paid_at);
  const paymentDay = await organizationDayOf({ context, at: existing.paid_at as Date });
  const reversalDay = await organizationDayOf({ context, at: paidAt });
  // Every day lock in date order (bug 77, DC13): a reversal dated before its payment's day takes its
  // own day first — the second take below, in recordPayment, finds it held.
  if (reversalDay < paymentDay) await repository.lockDay({ branchId, date: reversalDay });
  const day = await repository.lockDay({ branchId, date: paymentDay });
  if (day?.status !== DAY_CLOSE_STATUS.CLOSED) {
    throw new ConflictError('errors:paymentDayOpen').withReason('day_open');
  }
  return recordReversal({
    context,
    payment: existing,
    paidAt,
    note: body.reason,
  });
}

/**
 * Bug 151: an advance that is used — a live credit holds some of it (a use on a bill, or a credit
 * from it to give back) — keeps its contact, stays with no bill, is neither deleted nor reversed,
 * and its amount never drops below what is used: a 409 `advance_used` (take the use back first).
 */
async function assertAdvanceUnused(options: {
  repository: PaymentsRepository;
  payment: BaseRecordRow;
  values?: Readonly<Record<string, unknown>>;
}): Promise<void> {
  const { repository, payment, values } = options;
  if (!PaymentsRepository.isAdvanceRow(payment)) return;
  const used = await repository.advanceUsed(payment.id);
  if (used <= 0) return;
  const stays =
    values !== undefined &&
    (!('invoice_id' in values) || values.invoice_id === null) &&
    (!('contact_id' in values) || values.contact_id === payment.contact_id) &&
    (!('amount' in values) || paiseOf(values.amount) >= paiseOf(used));
  if (!stays) throw new ConflictError('errors:paymentAdvanceUsed').withReason('advance_used');
}

/**
 * Bug 151 (RC11): uses an advance on a bill in one request — a `give` credit from the advance
 * (`source_payment_id`), used on the bill at once by a receipt paid by `credit` that names the
 * advance (`advance_payment_id`). No money moves: the day's cash stays, and the advance's own day
 * — closed or not — never changes; the receipt lands on today at the bill's branch.
 *
 * @remarks
 * - **Algorithm:** the advance is held first (the action's row lock), then the bill `FOR UPDATE`
 *   (a new credit no one else can hold comes between them) — so two uses of one advance at the
 *   same moment run one after the other, and the second sees what the first used. Payment row,
 *   then pending credit, then bills, as every money write.
 * - **Failure modes:** `ConflictError` `not_advance` (not a live advance — a bill's receipt, a
 *   credit's, deleted or reversed), `other_contact` (the bill is another contact's, or gone),
 *   `nothing_due` (nothing due on it, or at a branch the caller cannot write in), `more_than_left`,
 *   `more_than_due`, `day_closed` (today, at the bill's branch).
 */
async function useAdvanceOnBill(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing, context } = input;
  const body = parseWithSchema({ schema: UseAdvanceOnBillDto, data: input.input });
  const repository = input.repository as PaymentsRepository;
  if (
    !PaymentsRepository.isAdvanceRow(existing) ||
    typeof existing.contact_id !== 'number' ||
    (await repository.hasLiveReversal(existing.id))
  ) {
    throw new ConflictError('errors:paymentNotAdvance').withReason('not_advance');
  }
  const ids = await resolveRecordIds({
    table: invoices,
    organizationId: context.organizationId,
    publicIds: [body.invoice_id],
  });
  const invoiceId = ids.get(body.invoice_id);
  const invoice =
    invoiceId === undefined
      ? null
      : await invoicesRepository.findById(invoiceId, { forUpdate: true });
  if (invoice?.contact_id !== existing.contact_id) {
    throw new ConflictError('errors:paymentAdvanceOtherContact').withReason('other_contact');
  }
  if (
    paiseOf(invoice.due_amount) <= 0 ||
    !(await canWriteInBranch({ branchId: invoice.branch_id as number, context }))
  ) {
    throw new ConflictError('errors:pendingCreditNothingDue').withReason('nothing_due');
  }
  const left = (await repository.findAdvanceLeft([existing.id])).get(existing.id) ?? 0;
  if (paiseOf(body.amount) > paiseOf(left)) {
    throw new ConflictError('errors:paymentAdvanceMoreThanLeft').withReason('more_than_left');
  }
  if (paiseOf(body.amount) > paiseOf(invoice.due_amount)) {
    throw new ConflictError('errors:paymentMoreThanDue').withReason('more_than_due');
  }
  const credit = await pendingCreditsRepository.insert({
    organization_id: context.organizationId,
    direction: PENDING_CREDIT_DIRECTION.GIVE,
    contact_id: existing.contact_id,
    amount: body.amount.toFixed(2),
    status: PENDING_CREDIT_STATUS.OPEN,
    reason: ADVANCE_USE_CREDIT_REASON,
    source_payment_id: existing.id,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  return recordPayment({
    context,
    values: {
      kind: PAYMENT_KIND.RECEIPT,
      direction: PAYMENT_DIRECTION.RECEIVED,
      branch_id: invoice.branch_id as number,
      contact_id: existing.contact_id,
      invoice_id: invoice.id,
      pending_credit_id: credit.id,
      advance_payment_id: existing.id,
      paid_at: serverDate(),
      ...splitsToColumns([{ mode: 'credit', amount: body.amount }]),
    },
  });
}

/**
 * A payment deleted or restored: its money leaves or comes back (an existing payment's money coming
 * back takes back the supplier credits laid meanwhile, RC18), and a refund's credit note goes with it
 * — and the package sessions it cancelled come back, or go again (bug 145).
 */
async function moveRemovedPayment(options: {
  row: BaseRecordRow;
  reversed: BaseRecordRow | undefined;
  restored: boolean;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { row, reversed, restored, context } = options;
  await applyPaymentEffects({
    context,
    row,
    reversed,
    sign: restored ? 1 : -1,
    releaseCredits: true,
  });
  if (typeof row.invoice_credit_note_id !== 'number') return;
  if (restored) {
    await creditNotesRepository.restore(row.invoice_credit_note_id, context.userId);
    // Bug 145: its cancelled sessions go again — a 409 `sessions_in_use` if used meanwhile
    await moveCreditNoteSessions({ creditNoteId: row.invoice_credit_note_id, sign: 1, context });
    return;
  }
  await moveCreditNoteSessions({ creditNoteId: row.invoice_credit_note_id, sign: -1, context });
  await creditNotesRepository.softDelete(
    row.invoice_credit_note_id,
    {
      delete_reason: String(row.delete_reason),
      delete_note: row.delete_note ?? null,
    },
    context.userId,
  );
}

/** The public ids a page's ledger rows name in `field` (none for a row that names none). */
function linkedPublicIds({
  outputs,
  field,
}: {
  outputs: readonly Record<string, unknown>[];
  field: string;
}): string[] {
  return outputs.flatMap((output) => (typeof output[field] === 'string' ? [output[field]] : []));
}

/** The link's entry for a row's linked public id — null when it names none. */
function linkOf<Link>({
  map,
  publicId,
}: {
  map: ReadonlyMap<string, Link>;
  publicId: unknown;
}): Link | null {
  return typeof publicId === 'string' ? (map.get(publicId) ?? null) : null;
}

/**
 * D81 (G-P3): the numbers of what each ledger row points at — the invoice (`#1042`, its statutory
 * number, type and due), the credit note (`CN-3`), the pending credit (`CR-2`), the stock purchase
 * and the medical order (their numbers and bill numbers) — one read per kind for the page.
 */
async function attachLinkNumbers({
  repository,
  outputs,
  organizationId,
}: {
  repository: PaymentsRepository;
  outputs: Record<string, unknown>[];
  organizationId: number;
}): Promise<void> {
  const numbers = await repository.findLinkNumbers(
    {
      invoiceIds: linkedPublicIds({ outputs, field: 'invoice_id' }),
      creditNoteIds: linkedPublicIds({ outputs, field: 'invoice_credit_note_id' }),
      pendingCreditIds: linkedPublicIds({ outputs, field: 'pending_credit_id' }),
      stockPurchaseIds: linkedPublicIds({ outputs, field: 'stock_purchase_id' }),
      medicalPurchaseOrderIds: linkedPublicIds({ outputs, field: 'medical_purchase_order_id' }),
    },
    organizationId,
  );
  for (const output of outputs) {
    output.invoice = linkOf({ map: numbers.invoices, publicId: output.invoice_id });
    output.invoice_credit_note_number = linkOf({
      map: numbers.creditNotes,
      publicId: output.invoice_credit_note_id,
    });
    output.pending_credit_number = linkOf({
      map: numbers.pendingCredits,
      publicId: output.pending_credit_id,
    });
    output.stock_purchase = linkOf({
      map: numbers.stockPurchases,
      publicId: output.stock_purchase_id,
    });
    output.medical_purchase_order = linkOf({
      map: numbers.medicalPurchaseOrders,
      publicId: output.medical_purchase_order_id,
    });
  }
}

/**
 * What a page of payments reads besides the rows (D81, bug 148): `is_settled`, the live reversal,
 * the edits, who recorded each, the medical sale and return of a return's refund (or its
 * reversal), what is left of an advance (bug 151), the numbers of what each points at and the
 * billed contact — one read per kind.
 */
async function decoratePayments({
  repository,
  outputs,
  context,
}: {
  repository: PaymentsRepository;
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const idsByPublicId = await resolveRecordIds({
    table: payments,
    organizationId: context.organizationId,
    publicIds: outputs.map((output) => String(output.id)),
  });
  const ids = [...idsByPublicId.values()];
  const settled = await repository.findSettled(ids, context.organizationId);
  const reversals = await repository.findReversals(ids);
  const edits = await repository.findEditSummaries(ids);
  const recordedBy = await findRecordedByMemberships({
    table: payments,
    ids,
    organizationId: context.organizationId,
  });
  const saleReturns = await repository.findSaleReturnsOfPayments(ids);
  const advancesLeft = await repository.findAdvanceLeft(ids);
  for (const output of outputs) {
    const id = idsByPublicId.get(String(output.id));
    if (id === undefined) continue;
    const summary = edits.get(id);
    const saleReturn = saleReturns.get(id);
    output.medical_sale_id = saleReturn?.medicalSaleId ?? null;
    output.medical_sale_return_id = saleReturn?.medicalSaleReturnId ?? null;
    output.is_settled = settled.has(id);
    output.reversed_by_payment_id = reversals.get(id) ?? null;
    output.edit_count = summary?.count ?? 0;
    output.last_edit = summary ? serializePaymentEdit(summary.last) : null;
    output.created_by_membership_id = recordedBy.get(id) ?? null;
    output.advance_left = advancesLeft.get(id) ?? null;
  }
  await attachLinkNumbers({ repository, outputs, organizationId: context.organizationId });
  await attachBilledContacts({ outputs, organizationId: context.organizationId });
}

/**
 * The payment rules (launch ROUTE #136, routes-final 8.C): what each kind needs, the day lock,
 * the money a payment moves on its invoice and pending credit, the recorded changes, the
 * reversal, and what a page reads.
 *
 * @remarks
 * - **Algorithm:** a create fixes the direction from the kind (B17), stores the splits as columns
 *   (B18), checks the kind's fields (B19) and its day (B6); once written, its money moves the
 *   invoice's paid amount and the pending credit's settled amount, and a `system` entry joins the
 *   contact's activity (B7); a supplier bill may pay a stock purchase (S11) or a received
 *   medical order (MD7). A change (open day —
 *   its old and new `paid_at`) keeps a refund's, reversal's or settlement's money and links, moves
 *   the invoice's and the purchase's paid amount by the difference and records the changed fields
 *   (B20). A delete or restore (open day) takes the money out or
 *   puts it back — a refund's credit note goes and comes back with it (B16) — onto an invoice that
 *   is still its contact's. The reverse action undoes a settled payment (B21); while its reversal
 *   is live the payment is neither changed nor deleted, and once it is deleted the payment may be
 *   reversed again (RC12). A medicine return's refund moves only with its return (RC9 — "Undo return"
 *   on the sale); its modes still change. A medical order due again takes its supplier's open credits
 *   at once, and a payment coming back takes them back first (RC18). A page reads who recorded each row and the numbers of what it
 *   points at (D81).
 * - **Failure modes:** `ValidationError` on `branch_id` (a closed branch's payment, without
 *   `branch:read` — LS20), `splits`, `contact_id`, `invoice_id`, `payee_name`,
 *   `expense_category`, `attachment_keys`; `ConflictError` `day_closed`, `more_than_due`,
 *   `more_than_paid`, `credit_closed`, `day_open`, `already_reversed`, `record_restore_conflict`,
 *   `refund_of_return`, `sessions_in_use` (a refund brought back whose cancelled sessions were used
 *   meanwhile, bug 145), `advance_used`, `more_than_left`, `not_advance`, `other_contact`,
 *   `nothing_due` (bug 151 — an advance used on a bill, the use_on_bill action).
 */
export function createPaymentsRules(repository: PaymentsRepository): BaseRecordRules {
  return {
    prepareCreate: async (values, context) => {
      values.direction = directionOf(String(values.kind));
      Object.assign(values, splitsToColumns(values.splits as PaymentSplit[]));
      delete values.splits;
      values.paid_at ??= serverDate();
      await assertKindFields(values);
      await requireConfirmedUploads({
        fileKeys: values.attachment_keys as string[] | undefined,
        field: 'attachment_keys',
        context,
      });
      await assertPaymentDayOpen({
        context,
        branchId: values.branch_id as number,
        paidAt: values.paid_at as Date,
      });
    },
    prepareUpdate: async (values, existing, context) => {
      await lockPendingCreditOf(existing);
      await assertMoneyBranch({ branchId: existing.branch_id as number, context });
      // Its day and, when it moves, its new day — taken in date order, like every day lock, so a
      // move cannot deadlock with a close carrying its count forward (bug 77, DC13).
      const days = [existing.paid_at as Date];
      if (values.paid_at instanceof Date) days.push(values.paid_at);
      days.sort((first, second) => first.getTime() - second.getTime());
      for (const paidAt of days) {
        await assertPaymentDayOpen({ context, branchId: existing.branch_id as number, paidAt });
      }
      await assertNotReversed({ repository, payment: existing });
      applySplits({ values, existing });
      assertLinksKept({ values, existing });
      await assertAdvanceUnused({ repository, payment: existing, values });
      await assertKindFields({ ...existing, ...values });
      if ('attachment_keys' in values) {
        await requireConfirmedUploads({
          fileKeys: values.attachment_keys as string[],
          field: 'attachment_keys',
          context,
        });
      }
    },
    prepareRemove: async (existing, context) => {
      await lockPendingCreditOf(existing);
      await assertMoneyBranch({ branchId: existing.branch_id as number, context });
      // Before the day: a closed day's refund of a return is refused for the right reason
      await assertRefundFollowsReturn({
        repository,
        payment: existing,
        counts: existing.kind === PAYMENT_KIND.REVERSAL,
      });
      await assertPaymentDayOpen({
        context,
        branchId: existing.branch_id as number,
        paidAt: existing.paid_at as Date,
      });
      await assertNotReversed({ repository, payment: existing });
      await assertAdvanceUnused({ repository, payment: existing });
      // Deleting a reversal puts the payment's money back on its invoice (LO6)
      if (existing.kind === PAYMENT_KIND.REVERSAL) {
        await assertNoteInvoiceStillPayers({ repository, payment: existing });
        await assertInvoiceStillPayers(existing);
        // …and the note of what it undid comes back with it: held store credit counts (bug 147)
        const undone =
          typeof existing.reverses_payment_id === 'number'
            ? await repository.findById(existing.reverses_payment_id)
            : null;
        if (undone) await assertNoteStillRefundable({ repository, payment: undone });
      }
    },
    prepareRestore: async (deleted, context) => {
      await lockPendingCreditOf(deleted);
      await assertMoneyBranch({ branchId: deleted.branch_id as number, context });
      await assertRefundFollowsReturn({
        repository,
        payment: deleted,
        counts: deleted.kind !== PAYMENT_KIND.REVERSAL,
      });
      await assertPaymentDayOpen({
        context,
        branchId: deleted.branch_id as number,
        paidAt: deleted.paid_at as Date,
      });
      await assertReversalStillFits({ repository, reversal: deleted });
      await assertNoteInvoiceStillPayers({ repository, payment: deleted });
      await assertInvoiceStillPayers(deleted);
      await assertNoteStillRefundable({ repository, payment: deleted });
    },
    afterWrite: async (row, change, context) => {
      if (change.kind === 'transition') return;
      const reversed = await reversedOf({ repository, row });
      if (change.kind === 'create') {
        await applyPaymentEffects({ context, row, reversed, sign: 1 });
        await writePaymentActivity({ context, row });
        return;
      }
      if (change.kind === 'update' && change.before) {
        await moveLinkedPaid({ before: change.before, after: row, reversed, context });
        await recordEdit({ repository, before: change.before, after: row, context });
        return;
      }
      await moveRemovedPayment({ row, reversed, restored: change.kind === 'restore', context });
    },
    actions: { reverse: reversePayment, use_on_bill: useAdvanceOnBill },
    decorate: (outputs, context) => decoratePayments({ repository, outputs, context }),
  };
}
