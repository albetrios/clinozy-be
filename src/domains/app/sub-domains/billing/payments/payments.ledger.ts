import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import {
  type BaseRecordRepository,
  type BaseRecordRow,
  listVisibleBranchIds,
  resolveRecordIds,
} from '@/domains/app/base-record.repository.js';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { CONTACT_ACTIVITY_TYPE } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.constants.js';
import { ContactActivitiesRepository } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.repository.js';
import { DAY_CLOSE_STATUS } from '@/domains/app/sub-domains/billing/day-closes/day-closes.constants.js';
import { ConflictError, fieldValidationError, ValidationError } from '@/shared/errors/index.js';
import { isPostgresUniqueViolation } from '@/shared/utils/infrastructure/postgres-error.util.js';
import { branches } from '@/domains/app/sub-domains/branches/branches.schema.js';
import {
  calendarDateInTimeZone,
  paiseOf,
  rupees,
  toAmount,
} from '@/shared/utils/validation/record-fields.util.js';
import { PENDING_CREDIT_STATUS } from '@/domains/app/sub-domains/billing/pending-credits/pending-credits.constants.js';
import { PendingCreditsRepository } from '@/domains/app/sub-domains/billing/pending-credits/pending-credits.repository.js';
import {
  PAYMENT_DIRECTION,
  PAYMENT_KIND,
  PAYMENT_MODE_VALUES,
  SUPPLIER_BILL_PURCHASE_FIELDS,
  type SupplierBillPurchaseField,
} from './payments.constants.js';
import { SuppliersRepository } from '@/domains/app/sub-domains/medical/suppliers/suppliers.repository.js';
import {
  applySupplierCredits,
  releaseSupplierCredits,
} from '@/domains/app/sub-domains/medical/suppliers/supplier-credits/supplier-credits.ledger.js';
import { InvoiceCreditNotesRepository } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.repository.js';
import { serverDate } from '@/shared/utils/infrastructure/server-clock.util.js';
import { moveCreditNoteSessions } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.sessions.js';
import { StockVendorsRepository } from '@/domains/app/sub-domains/stock/stock-vendors/stock-vendors.repository.js';
import {
  liveReversalConflictOf,
  PAYMENT_MODE_COLUMNS,
  PaymentsRepository,
} from './payments.repository.js';

const contactActivitiesRepository = new ContactActivitiesRepository();
const creditNotesRepository = new InvoiceCreditNotesRepository();
const paymentsRepository = new PaymentsRepository();
const pendingCreditsRepository = new PendingCreditsRepository();

/** A split mode. */
export type PaymentMode = (typeof PAYMENT_MODE_VALUES)[number];

/** One split as the API reads and writes it (B18). */
export interface PaymentSplit {
  mode: PaymentMode;
  amount: number;
}

/** The split columns and the amount they add up to (B18). */
export interface PaymentSplitColumns {
  amount: number;
  cash_amount: number;
  upi_amount: number;
  card_amount: number;
  credit_amount: number;
}

/** B18: the splits as columns, and `amount` their total. */
export function splitsToColumns(splits: readonly PaymentSplit[]): PaymentSplitColumns {
  const paise = { cash: 0, upi: 0, card: 0, credit: 0 };
  for (const split of splits) paise[split.mode] += paiseOf(split.amount);
  return {
    amount: (paise.cash + paise.upi + paise.card + paise.credit) / 100,
    cash_amount: paise.cash / 100,
    upi_amount: paise.upi / 100,
    card_amount: paise.card / 100,
    credit_amount: paise.credit / 100,
  };
}

/** B18: a row's non-zero split columns as `[{ mode, amount }]`, in the modes' order. */
export function columnsToSplits(row: Readonly<Record<string, unknown>>): PaymentSplit[] {
  return PAYMENT_MODE_VALUES.flatMap((mode) => {
    const amount = toAmount(row[PAYMENT_MODE_COLUMNS[mode]]) ?? 0;
    return amount > 0 ? [{ mode, amount }] : [];
  });
}

/** The organization's calendar day a moment falls on (its time zone) — a payment's day (B6). */
export async function organizationDayOf({
  context,
  at,
}: {
  context: BaseRecordWriteContext;
  at: Date;
}): Promise<string> {
  const { timezone } = await context.ports.organizationSettings(context.scope);
  return calendarDateInTimeZone({ timeZone: timezone, at });
}

/**
 * B4, D9: whether the caller may write in a branch — any with `branch:read`, else only one of
 * their own open ones (LS8); without a user (an API key) and without `branch:read`, none.
 */
export async function canWriteInBranch(options: {
  branchId: number;
  context: BaseRecordWriteContext;
}): Promise<boolean> {
  return createBranchWriteCheck(options.context)(options.branchId);
}

/**
 * {@link canWriteInBranch} for many branches of one caller (DC26): `branch:read` and the caller's
 * open branches are read once, on the first branch asked about; each branch after is a lookup.
 */
export function createBranchWriteCheck(
  context: BaseRecordWriteContext,
): (branchId: number) => Promise<boolean> {
  let writable: Promise<ReadonlySet<number> | 'every'> | undefined;
  const readWritable = async (): Promise<ReadonlySet<number> | 'every'> => {
    if (await context.can(APP_PERMISSIONS.BRANCH_READ)) return 'every';
    if (context.userId === null) return new Set();
    const mine = await listVisibleBranchIds({
      organizationId: context.organizationId,
      userId: context.userId,
      openOnly: true,
    });
    return new Set(mine);
  };
  return async (branchId) => {
    writable ??= readWritable();
    const found = await writable;
    return found === 'every' || found.has(branchId);
  };
}

/**
 * LS8, LS20: money moves at a branch the caller may write in — a bill or a payment of their closed
 * branch is theirs to read, not to take, give, change or put back money on: a 400 on `branch_id`.
 */
export async function assertMoneyBranch(options: {
  branchId: number;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (await canWriteInBranch(options)) return;
  throw fieldValidationError({
    field: 'branch_id',
    messageKey: 'errors:validation.branchNotYours',
  });
}

/**
 * B4, D9: the branch money moves at — live here and, without `branch:read`, one of the caller's
 * (as on `POST /payments`); a 400 on `field` otherwise. A stock purchase's "Paid" (S11), paying a
 * supplier (MD10), settling a pending credit with money (B24).
 */
export async function requirePaymentBranchId(options: {
  branchPublicId: string;
  field: string;
  context: BaseRecordWriteContext;
}): Promise<number> {
  const { branchPublicId, field, context } = options;
  const branchId = (
    await resolveRecordIds({
      table: branches,
      organizationId: context.organizationId,
      publicIds: [branchPublicId],
    })
  ).get(branchPublicId);
  if (branchId === undefined || !(await canWriteInBranch({ branchId, context }))) {
    throw new ValidationError('errors:validation.branchNotYours', { field }, undefined, [
      { field: field, messageKey: 'errors:validation.branchNotYours' },
    ]);
  }
  return branchId;
}

/**
 * B6: the payment's day — its branch and the organization date of `paid_at` — must be open; the
 * day close is read `FOR SHARE`, so a close and the write never interleave.
 */
export async function assertPaymentDayOpen(options: {
  context: BaseRecordWriteContext;
  branchId: number;
  paidAt: Date;
}): Promise<void> {
  const date = await organizationDayOf({ context: options.context, at: options.paidAt });
  const day = await paymentsRepository.lockDay({ branchId: options.branchId, date });
  if (day?.status === DAY_CLOSE_STATUS.CLOSED) {
    throw new ConflictError('errors:paymentDayClosed', { date }).withReason('day_closed');
  }
}

/** How a payment moves its invoice's money: what is paid, and what its credit notes refunded. */
export interface InvoiceMoneyMove {
  paid: number;
  refunded: number;
}

/** No move at all. */
const NO_INVOICE_MOVE: InvoiceMoneyMove = { paid: 0, refunded: 0 };

/**
 * The move scaled by `factor` (−1 undoes it), or the difference `move − minus`.
 *
 * @remarks
 * - **Algorithm:** component by component.
 * - **Failure modes:** none.
 */
export function scaleInvoiceMove({
  move,
  factor = 1,
  minus = NO_INVOICE_MOVE,
}: {
  move: InvoiceMoneyMove;
  factor?: number;
  minus?: InvoiceMoneyMove;
}): InvoiceMoneyMove {
  return {
    paid: factor * move.paid - minus.paid,
    refunded: factor * move.refunded - minus.refunded,
  };
}

/**
 * What a payment does to its invoice's money (8.10, B16): a receipt adds to what is paid; a refund
 * — always against a credit note — moves its money from paid to refunded, so the invoice owes no
 * more than before it; a reversal undoes what it reverses; nothing else touches it.
 *
 * @remarks
 * - **Algorithm:** by kind; a reversal is the negated effect of the payment it reverses.
 * - **Failure modes:** none.
 */
export function invoiceEffect({
  row,
  reversed,
}: {
  row: Readonly<Record<string, unknown>>;
  reversed?: BaseRecordRow | undefined;
}): InvoiceMoneyMove {
  const amount = toAmount(row.amount) ?? 0;
  if (row.kind === PAYMENT_KIND.RECEIPT) return { paid: amount, refunded: 0 };
  if (row.kind === PAYMENT_KIND.REFUND) return { paid: -amount, refunded: amount };
  if (row.kind === PAYMENT_KIND.REVERSAL && reversed) {
    return scaleInvoiceMove({ move: invoiceEffect({ row: reversed }), factor: -1 });
  }
  return NO_INVOICE_MOVE;
}

/**
 * Bug 147: what a payment does to the invoice of the credit note it carries besides its own — a
 * receipt paid by a credit that names another bill gives that bill's money back (from paid to
 * refunded), as a refund would; its reversal undoes it; nothing else moves a second bill (a
 * refund's note is on its own invoice, {@link invoiceEffect}).
 *
 * @remarks
 * - **Algorithm:** a receipt with `invoice_credit_note_id` → `{ paid: −amount, refunded: +amount }`;
 *   a reversal → the negated effect of the receipt it reverses (a reversal carries no note — the
 *   partial unique index allows one payment per note).
 * - **Failure modes:** none.
 */
export function creditNoteInvoiceEffect({
  row,
  reversed,
}: {
  row: Readonly<Record<string, unknown>>;
  reversed?: BaseRecordRow | undefined;
}): InvoiceMoneyMove {
  if (row.kind === PAYMENT_KIND.REVERSAL && reversed) {
    return scaleInvoiceMove({ move: creditNoteInvoiceEffect({ row: reversed }), factor: -1 });
  }
  if (row.kind !== PAYMENT_KIND.RECEIPT || typeof row.invoice_credit_note_id !== 'number') {
    return NO_INVOICE_MOVE;
  }
  const amount = toAmount(row.amount) ?? 0;
  return { paid: -amount, refunded: amount };
}

/**
 * Bug 147: the invoice of the credit note a receipt (or the receipt a reversal undoes) carries —
 * the bill a credit used elsewhere gives its money back on; null when there is none.
 */
export async function creditNoteInvoiceIdOf(options: {
  row: Readonly<Record<string, unknown>>;
  reversed?: BaseRecordRow | undefined;
}): Promise<number | null> {
  const carrier = options.row.kind === PAYMENT_KIND.REVERSAL ? options.reversed : options.row;
  if (carrier?.kind !== PAYMENT_KIND.RECEIPT) return null;
  const noteId = carrier.invoice_credit_note_id;
  return typeof noteId === 'number' ? paymentsRepository.findInvoiceIdOfCreditNote(noteId) : null;
}

/**
 * B5, B16, B21: moves an invoice's paid and refunded amounts by `move` in one guarded statement —
 * more than it owes is a 409 `more_than_due`, under nothing paid a 409 `more_than_paid`.
 */
export async function applyInvoicePaid(options: {
  context: BaseRecordWriteContext;
  invoiceId: unknown;
  move: InvoiceMoneyMove;
}): Promise<void> {
  const { move } = options;
  if (typeof options.invoiceId !== 'number' || (move.paid === 0 && move.refunded === 0)) return;
  const moved = await paymentsRepository.adjustInvoicePaid({
    invoiceId: options.invoiceId,
    paidDelta: move.paid,
    refundedDelta: move.refunded,
    userId: options.context.userId,
  });
  if (moved) return;
  throw move.paid > 0
    ? new ConflictError('errors:paymentMoreThanDue').withReason('more_than_due')
    : new ConflictError('errors:paymentMoreThanPaid').withReason('more_than_paid');
}

/**
 * What a payment does to the paid amount of the purchase `field` names (S11, MD7): a supplier bill
 * adds, its reversal takes it away; nothing else touches it.
 */
export function purchaseEffect({
  row,
  field,
  reversed,
}: {
  row: Readonly<Record<string, unknown>>;
  field: SupplierBillPurchaseField;
  reversed?: BaseRecordRow | undefined;
}): number {
  if (typeof row[field] !== 'number') return 0;
  if (row.kind === PAYMENT_KIND.SUPPLIER_BILL) return toAmount(row.amount) ?? 0;
  if (row.kind === PAYMENT_KIND.REVERSAL && reversed)
    return -purchaseEffect({ row: reversed, field });
  return 0;
}

/** The party each purchase owes: its column on the purchase, and its records. */
const PURCHASE_PARTIES = {
  medical_purchase_order_id: {
    column: 'supplier_id',
    resource: 'supplier',
    repository: new SuppliersRepository(),
  },
  stock_purchase_id: {
    column: 'stock_vendor_id',
    resource: 'stock_vendor',
    repository: new StockVendorsRepository(),
  },
} as const satisfies Record<
  SupplierBillPurchaseField,
  { column: string; resource: string; repository: BaseRecordRepository }
>;

/**
 * Money owed needs someone it is owed to: a purchase left with something due brings its supplier or
 * vendor back when it was deleted (only one with nothing owed can be) — else the dues show in no
 * total. A live one is kept locked, so a delete at that moment waits and then refuses.
 *
 * @remarks
 * - **Failure modes:** `ConflictError` `record_restore_conflict` when another live one took its name.
 */
export async function bringBackOwedParty(options: {
  context: BaseRecordWriteContext;
  field: SupplierBillPurchaseField;
  purchase: BaseRecordRow;
}): Promise<void> {
  if ((toAmount(options.purchase.due_amount) ?? 0) <= 0) return;
  const { column, resource, repository } = PURCHASE_PARTIES[options.field];
  const partyId = options.purchase[column] as number;
  if (await repository.findById(partyId, { forShare: true })) return;
  let party: BaseRecordRow | null;
  try {
    party = await repository.restore(partyId, options.context.userId);
  } catch (error) {
    if (!isPostgresUniqueViolation(error)) throw error;
    throw new ConflictError('errors:owedPartyNameTaken').withReason('record_restore_conflict');
  }
  if (party) options.context.onBroughtBack({ resource, publicId: party.public_id });
}

/** The purchase's paid amount moved by `delta` in one guarded statement — null when refused. */
function adjustPurchase(options: {
  context: BaseRecordWriteContext;
  field: SupplierBillPurchaseField;
  purchaseId: number;
  delta: number;
}): Promise<BaseRecordRow | null> {
  return paymentsRepository.adjustPurchasePaid({
    field: options.field,
    purchaseId: options.purchaseId,
    delta: options.delta,
    userId: options.context.userId,
  });
}

/**
 * S11, MD7: moves the paid amount of the purchase `field` names by `delta` in one guarded
 * statement — over what is due is a 409 `more_than_due`, under nothing a 409 `more_than_paid`; money
 * taken off is owed again ({@link bringBackOwedParty}). RC18 (bug 153): a medical order due again
 * takes its supplier's credits at once — every credit taken back and laid again, the oldest credit
 * on the oldest bill still due, so where a credit ends never depends on which bill fell due first
 * (nor which of two writes at once ran first); with `releaseCredits` (an existing
 * payment coming back — an Undo, a deleted reversal, a raised edit, never a new payment) the credits
 * that took its room meanwhile are taken back first, then laid again on what is still due.
 *
 * @remarks
 * - **Algorithm:** money taken off holds the purchase's party before the purchase — the order paying
 *   a supplier locks them in, so the two never wait for each other; a move of a supplier's credits
 *   holds the supplier `FOR UPDATE`, so two of them run one after the other, and the credits are
 *   locked before the orders ({@link applySupplierCredits}). A credit is never applied over its
 *   amount, nor an order paid and credited over its total (the guarded statements).
 * - **Failure modes:** `ConflictError` `more_than_due`, `more_than_paid`, `record_restore_conflict`,
 *   `record_changed`.
 */
export async function applyPurchasePaid(options: {
  context: BaseRecordWriteContext;
  field: SupplierBillPurchaseField;
  purchaseId: unknown;
  delta: number;
  releaseCredits?: boolean | undefined;
}): Promise<void> {
  const { context, field, delta } = options;
  if (typeof options.purchaseId !== 'number' || delta === 0) return;
  const purchaseId = options.purchaseId;
  const movesCredits =
    field === 'medical_purchase_order_id' && (delta < 0 || options.releaseCredits === true);
  const partyId =
    delta < 0 || movesCredits
      ? await lockPurchaseParty({ field, purchaseId, forUpdate: movesCredits })
      : null;
  let moved = await adjustPurchase({ context, field, purchaseId, delta });
  if (!moved && movesCredits && delta > 0 && partyId !== null) {
    await releaseSupplierCredits({ context, supplierId: partyId });
    moved = await adjustPurchase({ context, field, purchaseId, delta });
  }
  if (!moved) throw purchaseMoveConflict(delta);
  if (movesCredits && partyId !== null) {
    // A bill due again is laid from the oldest: the credits a newer bill took meanwhile come back
    // first — whichever bill fell due first, or ran first of two at once (bug 153)
    if (delta < 0) await releaseSupplierCredits({ context, supplierId: partyId });
    await applySupplierCredits({ context, supplierId: partyId });
  }
  if (delta < 0) await bringBackOwedParty({ context, field, purchase: moved });
}

/**
 * Finds and locks the party a purchase is owed to, before the purchase is touched.
 *
 * @remarks
 * - **Algorithm:** `FOR UPDATE` when the supplier's credits move (two such moves run one after the
 *   other), `FOR SHARE` otherwise; null when the purchase names no party.
 */
async function lockPurchaseParty(options: {
  field: SupplierBillPurchaseField;
  purchaseId: number;
  forUpdate: boolean;
}): Promise<number | null> {
  const { field, purchaseId, forUpdate } = options;
  const partyId = await paymentsRepository.findPurchasePartyId({ field, purchaseId });
  if (partyId !== null) {
    await PURCHASE_PARTIES[field].repository.findById(
      partyId,
      forUpdate ? { forUpdate: true } : { forShare: true },
    );
  }
  return partyId;
}

/** The conflict a purchase move that did not fit raises: over the amount due, or over what was paid. */
function purchaseMoveConflict(delta: number): ConflictError {
  return delta > 0
    ? new ConflictError('errors:paymentMoreThanDue').withReason('more_than_due')
    : new ConflictError('errors:paymentMoreThanPaid').withReason('more_than_paid');
}

/** B7: a billing event in the contact's activity — a `system` entry linked to the invoice or payment. */
export async function writeBillingActivity(options: {
  context: BaseRecordWriteContext;
  contactId: unknown;
  body: string;
  link: { invoice_id: number } | { payment_id: number };
}): Promise<void> {
  if (typeof options.contactId !== 'number') return;
  await contactActivitiesRepository.insert({
    organization_id: options.context.organizationId,
    contact_id: options.contactId,
    type: CONTACT_ACTIVITY_TYPE.SYSTEM,
    body: options.body,
    ...options.link,
    created_by_user_id: options.context.userId,
    updated_by_user_id: options.context.userId,
  });
}

/**
 * The activity line of a receipt: the money received and the pending credit used apart — a credit
 * used on a bill moved no money, so it never reads "Payment received" (#210).
 */
function receiptActivityBody(row: Readonly<Record<string, unknown>>): string {
  const creditPaise = paiseOf(row.credit_amount);
  const moneyPaise = paiseOf(row.amount) - creditPaise;
  const received = `Payment received: ${rupees(moneyPaise / 100)}`;
  const used = `Credit used: ${rupees(creditPaise / 100)}`;
  if (creditPaise <= 0) return received;
  return moneyPaise <= 0 ? used : `${received} · ${used}`;
}

/**
 * The activity line of a reversal: a reversed credit use gave no money back, so it reads as a credit
 * use reversed, apart from any money reversed (#210).
 */
function reversalActivityBody(row: Readonly<Record<string, unknown>>): string {
  const creditPaise = paiseOf(row.credit_amount);
  const moneyPaise = paiseOf(row.amount) - creditPaise;
  const reversed = `Payment reversed: ${rupees(moneyPaise / 100)}`;
  const creditReversed = `Credit use reversed: ${rupees(creditPaise / 100)}`;
  if (creditPaise <= 0) return reversed;
  return moneyPaise <= 0 ? creditReversed : `${reversed} · ${creditReversed}`;
}

/** The activity line of a payment that moves a contact's money (B7); a used credit says so (#210). */
export function paymentActivityBody(row: Readonly<Record<string, unknown>>): string | null {
  if (row.kind === PAYMENT_KIND.RECEIPT) return receiptActivityBody(row);
  const amount = rupees(toAmount(row.amount) ?? 0);
  if (row.kind === PAYMENT_KIND.REFUND) return `Refund given: ${amount}`;
  if (row.kind === PAYMENT_KIND.MONEY_BACK) return `Money back: ${amount}`;
  if (row.kind === PAYMENT_KIND.REVERSAL) return reversalActivityBody(row);
  return null;
}

/**
 * What a payment does to its pending credit's settled amount (B24): a settlement adds, a reversal
 * of one takes it away; nothing else touches it.
 */
export function pendingCreditEffect(row: Readonly<Record<string, unknown>>): number {
  if (typeof row.pending_credit_id !== 'number') return 0;
  const amount = toAmount(row.amount) ?? 0;
  return row.kind === PAYMENT_KIND.REVERSAL ? -amount : amount;
}

/**
 * The status a settlement leaves its credit in once nothing is left (B23) — by the settling
 * payment's kind, never a reversal's: deleting a reversal settles the credit as the payment it
 * undid had. A receipt paid by the credit is `used`; one paid in money (a `take` got back on the
 * bill it names, bug 150) is `got_back`.
 */
export function settledStatusOf(row: Readonly<Record<string, unknown>>): string {
  if (row.kind === PAYMENT_KIND.MONEY_BACK) return PENDING_CREDIT_STATUS.GOT_BACK;
  if (row.kind === PAYMENT_KIND.RECEIPT) {
    // Bug 150: money received on the bill a `take` names is got back; a credit paying a bill is used
    return (toAmount(row.credit_amount) ?? 0) > 0
      ? PENDING_CREDIT_STATUS.USED
      : PENDING_CREDIT_STATUS.GOT_BACK;
  }
  return PENDING_CREDIT_STATUS.GIVEN_BACK;
}

/**
 * B24: moves a pending credit's settled amount by `delta` in one guarded statement — over what is
 * left, or a credit that is gone, is a 409 `credit_closed`.
 */
async function applyPendingCreditSettled(options: {
  context: BaseRecordWriteContext;
  row: Readonly<Record<string, unknown>>;
  reversed?: BaseRecordRow | undefined;
  delta: number;
}): Promise<void> {
  const { row } = options;
  if (typeof row.pending_credit_id !== 'number' || options.delta === 0) return;
  const moved = await pendingCreditsRepository.adjustSettled({
    id: row.pending_credit_id,
    delta: options.delta,
    settledStatus: settledStatusOf(options.reversed ?? row),
    userId: options.context.userId,
  });
  if (!moved) throw new ConflictError('errors:pendingCreditClosed').withReason('credit_closed');
}

/**
 * One rule for every credit note a payment carries (a refund's, a credit used on another bill —
 * bug 147, RC9): it is live exactly while its money counts. A reversal that undoes the payment
 * deletes the note with it (`sign` 1 — written or restored), and deleting the reversal brings it
 * back (`sign` −1), so the credit-notes list and the void guards never count money taken back — and
 * the package sessions the note cancelled come back with the money, or go again (bug 145).
 */
async function moveReversedCreditNote(options: {
  context: BaseRecordWriteContext;
  row: Readonly<Record<string, unknown>>;
  reversed?: BaseRecordRow | undefined;
  sign: 1 | -1;
}): Promise<void> {
  const { context, row, reversed } = options;
  const noteId = reversed?.invoice_credit_note_id;
  if (row.kind !== PAYMENT_KIND.REVERSAL || typeof noteId !== 'number') return;
  if (options.sign === -1) {
    await creditNotesRepository.restore(noteId, context.userId);
    // Bug 145: the package sessions it cancelled go again
    await moveCreditNoteSessions({ creditNoteId: noteId, sign: 1, context });
    return;
  }
  await moveCreditNoteSessions({ creditNoteId: noteId, sign: -1, context });
  const note = typeof row.note === 'string' && row.note !== '' ? `: ${row.note}` : '';
  await creditNotesRepository.softDelete(
    noteId,
    { delete_reason: 'other', delete_note: `Reversed${note}`.slice(0, 280) },
    context.userId,
  );
}

/**
 * Bug 147 (lock order): takes the pending credit a payment settles `FOR UPDATE` — before any
 * invoice. Settling a credit holds it first and then its bills, so every other write that moves a
 * settlement (its delete, restore, edit or reversal, and {@link applyPaymentEffects}) takes the
 * credit right after the payment row, before a bill: the two never wait for each other in a circle.
 * A payment that settles none takes nothing. Bug 151: a use of an advance takes the advance (a
 * payment row) before its credit, as the use itself does.
 */
export async function lockPendingCreditOf(
  payment: Readonly<Record<string, unknown>>,
): Promise<void> {
  // Bug 151: the advance a use draws from is a payment row — taken before its credit
  if (typeof payment.advance_payment_id === 'number') {
    await paymentsRepository.findById(payment.advance_payment_id, {
      forUpdate: true,
      includeDeleted: true,
    });
  }
  if (typeof payment.pending_credit_id !== 'number') return;
  await pendingCreditsRepository.findById(payment.pending_credit_id, {
    forUpdate: true,
    includeDeleted: true,
  });
}

/**
 * Bug 151 (RC11): the credit an advance used on a bill writes is live exactly while its use counts —
 * the use receipt written or restored, or its reversal deleted, brings it back (`revive`, before its
 * settled amount moves); the use deleted, or reversed, takes it away (`retire`, after) — so what is
 * left of the advance ({@link PaymentsRepository.findAdvanceLeft}) comes back and goes again with
 * the use, and no open credit is left to count the same money twice.
 */
function advanceCreditMoveOf(options: {
  row: Readonly<Record<string, unknown>>;
  sign: 1 | -1;
}): 'revive' | 'retire' | null {
  const { row, sign } = options;
  if (typeof row.advance_payment_id !== 'number' || typeof row.pending_credit_id !== 'number') {
    return null;
  }
  const counts = row.kind === PAYMENT_KIND.REVERSAL ? -sign : sign;
  return counts === 1 ? 'revive' : 'retire';
}

/**
 * Bug 151: brings an advance's use credit back before its use counts again — at most what is left
 * of the advance (the advance locked first, {@link lockPendingCreditOf}); a 409 `more_than_left`
 * when the advance was used elsewhere meanwhile, deleted or reversed.
 */
async function reviveAdvanceCredit(options: {
  context: BaseRecordWriteContext;
  row: Readonly<Record<string, unknown>>;
}): Promise<void> {
  const { context, row } = options;
  const credit = await pendingCreditsRepository.findById(row.pending_credit_id as number, {
    includeDeleted: true,
  });
  if (!credit || credit.deleted_at === null) return;
  const left =
    (await paymentsRepository.findAdvanceLeft([row.advance_payment_id as number])).get(
      row.advance_payment_id as number,
    ) ?? 0;
  if (paiseOf(credit.amount) > paiseOf(left)) {
    throw new ConflictError('errors:paymentAdvanceMoreThanLeft').withReason('more_than_left');
  }
  await pendingCreditsRepository.restore(credit.id, context.userId);
}

/** Bug 151: takes an advance's use credit away once its use no longer counts (nothing settled on it). */
async function retireAdvanceCredit(options: {
  context: BaseRecordWriteContext;
  row: Readonly<Record<string, unknown>>;
}): Promise<void> {
  await pendingCreditsRepository.softDelete(
    options.row.pending_credit_id as number,
    { delete_reason: 'other', delete_note: 'The use of the advance was taken back' },
    options.context.userId,
  );
}

/**
 * Applies a payment's money to what it points at — the invoice's paid amount (B5, B21), the bill
 * of the credit note a credit used elsewhere carries (bug 147, {@link creditNoteInvoiceEffect}),
 * the pending credit's settled amount (B24), the purchase's paid amount (S11, MD7) and, for a
 * reversal, the credit note of what it undoes ({@link moveReversedCreditNote}) — `sign` 1 when it
 * is written or restored, −1 when deleted; `releaseCredits` when an existing payment's
 * money comes back onto a medical order (RC18, {@link applyPurchasePaid}).
 *
 * @remarks
 * - **Algorithm:** the pending credit it settles first ({@link lockPendingCreditOf} — the order a
 *   settle takes); then a payment that moves two bills locks both, in id order, so it never waits
 *   in a circle with another two-bill write; then its own bill, then the note's, then the credit's
 *   settled amount — an advance's use credit comes back before it and goes after it (bug 151).
 * - **Failure modes:** `ConflictError` `more_than_due`, `more_than_paid`, `credit_closed`,
 *   `more_than_left` (an advance's use brought back when the advance is used elsewhere).
 */
export async function applyPaymentEffects(options: {
  context: BaseRecordWriteContext;
  row: Readonly<Record<string, unknown>>;
  reversed?: BaseRecordRow | undefined;
  sign: 1 | -1;
  releaseCredits?: boolean | undefined;
}): Promise<void> {
  const { context, row, sign } = options;
  await lockPendingCreditOf(row);
  const noteInvoiceId = await creditNoteInvoiceIdOf({ row, reversed: options.reversed });
  if (noteInvoiceId !== null && typeof row.invoice_id === 'number') {
    await paymentsRepository.lockInvoices([row.invoice_id, noteInvoiceId]);
  }
  await applyInvoicePaid({
    context,
    invoiceId: row.invoice_id,
    move: scaleInvoiceMove({
      move: invoiceEffect({ row, reversed: options.reversed }),
      factor: sign,
    }),
  });
  await applyInvoicePaid({
    context,
    invoiceId: noteInvoiceId,
    move: scaleInvoiceMove({
      move: creditNoteInvoiceEffect({ row, reversed: options.reversed }),
      factor: sign,
    }),
  });
  const advanceMove = advanceCreditMoveOf({ row, sign });
  if (advanceMove === 'revive') await reviveAdvanceCredit({ context, row });
  await applyPendingCreditSettled({
    context,
    row,
    reversed: options.reversed,
    delta: sign * pendingCreditEffect(row),
  });
  if (advanceMove === 'retire') await retireAdvanceCredit({ context, row });
  await moveReversedCreditNote({ context, row, reversed: options.reversed, sign });
  for (const field of SUPPLIER_BILL_PURCHASE_FIELDS) {
    await applyPurchasePaid({
      context,
      field,
      purchaseId: row[field],
      delta: sign * purchaseEffect({ row, field, reversed: options.reversed }),
      releaseCredits: options.releaseCredits,
    });
  }
}

/** B7: the contact's `system` entry for a payment that moves their money. */
export async function writePaymentActivity(options: {
  context: BaseRecordWriteContext;
  row: BaseRecordRow;
}): Promise<void> {
  const body = paymentActivityBody(options.row);
  if (body === null) return;
  await writeBillingActivity({
    context: options.context,
    contactId: options.row.contact_id,
    body,
    link: { payment_id: options.row.id },
  });
}

/**
 * Writes a payment another write makes in its transaction — the invoice's "Paid now" receipt
 * (B13), a credit note's refund (B16), a pending credit's settlement (B24), a reversal (B21), a
 * purchase's "Paid" (S11, MD7): the day lock, the row, what it points at, the activity entry.
 *
 * @remarks
 * - **Failure modes:** `ValidationError` on `branch_id` ({@link assertMoneyBranch}); `ConflictError` `day_closed`, `more_than_due`, `more_than_paid`, `credit_closed`.
 */
export async function recordPayment(options: {
  context: BaseRecordWriteContext;
  values: Record<string, unknown> & { branch_id: number; paid_at: Date; kind: string };
  reversed?: BaseRecordRow;
}): Promise<BaseRecordRow> {
  const { context, values } = options;
  await assertMoneyBranch({ branchId: values.branch_id, context });
  await assertPaymentDayOpen({ context, branchId: values.branch_id, paidAt: values.paid_at });
  const row = await paymentsRepository.insert({
    ...values,
    organization_id: context.organizationId,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  await applyPaymentEffects({ context, row, reversed: options.reversed, sign: 1 });
  await writePaymentActivity({ context, row });
  return row;
}

/**
 * B21: the values of the reversal of a settled payment — opposite to it, pointing at it, with the
 * same splits and links, on `paidAt`; `note` is why.
 */
export function reversalValues(options: {
  payment: BaseRecordRow;
  paidAt: Date;
  note: string;
}): Record<string, unknown> & { branch_id: number; paid_at: Date; kind: string } {
  const { payment } = options;
  return {
    kind: PAYMENT_KIND.REVERSAL,
    direction:
      payment.direction === PAYMENT_DIRECTION.RECEIVED
        ? PAYMENT_DIRECTION.PAID
        : PAYMENT_DIRECTION.RECEIVED,
    branch_id: payment.branch_id as number,
    paid_at: options.paidAt,
    amount: payment.amount,
    cash_amount: payment.cash_amount,
    upi_amount: payment.upi_amount,
    card_amount: payment.card_amount,
    credit_amount: payment.credit_amount,
    contact_id: payment.contact_id,
    invoice_id: payment.invoice_id,
    pending_credit_id: payment.pending_credit_id,
    stock_purchase_id: payment.stock_purchase_id,
    medical_purchase_order_id: payment.medical_purchase_order_id,
    advance_payment_id: payment.advance_payment_id ?? null,
    reverses_payment_id: payment.id,
    note: options.note,
  };
}

/**
 * B21: writes the reversal of a settled payment; a second live one at the same moment (the partial
 * unique index, RC12) is a 409 `already_reversed`.
 *
 * @remarks
 * - **Failure modes:** as {@link recordPayment}; `ConflictError` `already_reversed`.
 */
export async function recordReversal(options: {
  context: BaseRecordWriteContext;
  payment: BaseRecordRow;
  paidAt: Date;
  note: string;
}): Promise<BaseRecordRow> {
  try {
    return await recordPayment({
      context: options.context,
      values: reversalValues(options),
      reversed: options.payment,
    });
  } catch (error) {
    throw liveReversalConflictOf(error) ?? error;
  }
}

/**
 * RC9 (bug 148): takes back the refund of a medicine return being undone — on its open day the
 * refund is deleted (its money back on the invoice); on a closed day a reversal dated today puts the
 * money back and the closed day never changes. Either way the return's credit note is deleted with
 * it: the return no longer gives anything back, so no list, total or void guard counts its note (the
 * reversal stays the money record, on today's open day). A refund already deleted or reversed
 * (before RC9) moved its money back already: only the note goes.
 *
 * @remarks
 * - **Algorithm:** `refund` is the credit note's refund, locked by the caller
 *   (`PaymentsRepository.lockRefundOfCreditNote`) before the bill — payment row, then pending
 *   credit, then bills; the day lock as any payment write (B6); the credit note deleted last, in
 *   the same transaction.
 * - **Failure modes:** `ValidationError` on `branch_id`; `ConflictError` `day_closed` (today closed,
 *   for the reversal), `more_than_due`, `more_than_paid`, `already_reversed`.
 */
export async function takeBackReturnRefund(options: {
  context: BaseRecordWriteContext;
  creditNoteId: number;
  refund: BaseRecordRow | null;
  note: string;
}): Promise<void> {
  const { context, creditNoteId, refund, note } = options;
  const removal = { delete_reason: 'other', delete_note: note };
  if (
    refund &&
    refund.deleted_at === null &&
    !(await paymentsRepository.hasLiveReversal(refund.id))
  ) {
    await takeBackRefundMoney({ context, refund, note, removal });
  }
  await creditNotesRepository.softDelete(creditNoteId, removal, context.userId);
}

/** RC9: a live, unreversed refund's money back — deleted on its open day, reversed today when closed. */
async function takeBackRefundMoney(options: {
  context: BaseRecordWriteContext;
  refund: BaseRecordRow;
  note: string;
  removal: { delete_reason: string; delete_note: string };
}): Promise<void> {
  const { context, refund, note } = options;
  const branchId = refund.branch_id as number;
  await assertMoneyBranch({ branchId, context });
  const day = await paymentsRepository.lockDay({
    branchId,
    date: await organizationDayOf({ context, at: refund.paid_at as Date }),
  });
  if (day?.status === DAY_CLOSE_STATUS.CLOSED) {
    await recordReversal({ context, payment: refund, paidAt: serverDate(), note });
    return;
  }
  await paymentsRepository.softDelete(refund.id, options.removal, context.userId);
  await applyPaymentEffects({ context, row: refund, sign: -1 });
}
