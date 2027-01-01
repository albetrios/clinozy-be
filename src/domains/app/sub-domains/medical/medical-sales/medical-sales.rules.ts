import {
  assertMoneyBranch,
  takeBackReturnRefund,
} from '@/domains/app/sub-domains/billing/payments/payments.ledger.js';
import { InvoiceCreditNotesRepository } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.repository.js';
import { PaymentsRepository } from '@/domains/app/sub-domains/billing/payments/payments.repository.js';
import { PendingCreditsRepository } from '@/domains/app/sub-domains/billing/pending-credits/pending-credits.repository.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { MEMBERSHIP_STATUS } from '@/domains/tenancy/sub-domains/membership/membership.constants.js';
import {
  type BaseRecordRow,
  findMembershipIdOfUser,
  resolveRecordIds,
} from '@/domains/app/base-record.repository.js';
import {
  BaseRecordCollectionPage,
  type BaseRecordActionInput,
  type BaseRecordCollectionInput,
  type BaseRecordRules,
  type BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { ContactsRepository } from '@/domains/app/sub-domains/contacts/contacts.repository.js';
import { recordCreditNote } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.rules.js';
import { recordStoreCredit } from '@/domains/app/sub-domains/billing/pending-credits/pending-credits.rules.js';
import { INVOICE_TYPE } from '@/domains/app/sub-domains/billing/invoices/invoices.constants.js';
import type { InvoicePaidNowInput } from '@/domains/app/sub-domains/billing/invoices/invoices.dto.js';
import type { InvoiceLineInput } from '@/domains/app/sub-domains/billing/invoices/invoices.lines.js';
import { InvoicesRepository } from '@/domains/app/sub-domains/billing/invoices/invoices.repository.js';
import {
  attachBilledContacts,
  recordInvoice,
} from '@/domains/app/sub-domains/billing/invoices/invoices.rules.js';
import { MedicinesRepository } from '@/domains/app/sub-domains/medical/medicines/medicines.repository.js';
import { medicines } from '@/domains/app/sub-domains/medical/medicines/medicines.schema.js';
import {
  drawMedicineFromBatches,
  type MedicineBatchDraw,
  moveMedicineBatch,
  unitSellingRate,
} from '@/domains/app/sub-domains/medical/medicines/medicines.stock.js';
import { PATIENT_PRESCRIPTION_STATUS } from '@/domains/app/sub-domains/patients/patient-prescriptions/patient-prescriptions.constants.js';
import { PatientPrescriptionsRepository } from '@/domains/app/sub-domains/patients/patient-prescriptions/patient-prescriptions.repository.js';
import { organizationToday } from '@/domains/app/sub-domains/patients/patients.rules.js';
import { ConflictError, fieldValidationError, NotFoundError } from '@/shared/errors/index.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import {
  paiseOf,
  rupees,
  splitRecordIds,
  toAmount,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  MEDICAL_SALE_REFUND_MODE,
  MEDICAL_SALE_RESTOCKED_REASON_VALUES,
  MEDICAL_SALE_STATUS,
} from './medical-sales.constants.js';
import {
  type CreateMedicalSaleInput,
  ReturnMedicalSaleDto,
  UndoMedicalSaleReturnDto,
  medicalSaleDuesQueryDto,
} from './medical-sales.dto.js';
import type { MedicalSaleLineRow, MedicalSalesRepository } from './medical-sales.repository.js';
import { serverDate } from '@/shared/utils/infrastructure/server-clock.util.js';

const contactsRepository = new ContactsRepository();
const creditNotesRepository = new InvoiceCreditNotesRepository();
const paymentsRepository = new PaymentsRepository();
const pendingCreditsRepository = new PendingCreditsRepository();
const invoicesRepository = new InvoicesRepository();
const medicinesRepository = new MedicinesRepository();
const prescriptionsRepository = new PatientPrescriptionsRepository();

/** `S-983` — a sale's display number. */
function saleLabel(sale: BaseRecordRow): string {
  return `S-${Number(sale.sale_number)}`;
}

/** MD19: the prescription a sale fills is an approved one of the buyer's patient file — else a 400. */
async function assertPrescriptionOfContact(options: {
  prescriptionId: unknown;
  contactId: number;
}): Promise<void> {
  if (typeof options.prescriptionId !== 'number') return;
  const file = await contactsRepository.findPatientFile(options.contactId);
  const prescription = await prescriptionsRepository.findById(options.prescriptionId);
  if (
    !file ||
    prescription?.patient_id !== file.id ||
    prescription.status !== PATIENT_PRESCRIPTION_STATUS.APPROVED
  ) {
    throw fieldValidationError({
      field: 'patient_prescription_id',
      messageKey: 'errors:validation.medicalSalePrescriptionNotTheBuyers',
    });
  }
}

/** "Prescribed by": active members of the organization — their ids; else a 400 `member_ids`. */
async function resolveMemberIds({
  publicIds,
  context,
}: {
  publicIds: readonly string[] | undefined;
  context: BaseRecordWriteContext;
}): Promise<number[]> {
  if (!publicIds || publicIds.length === 0) return [];
  const ids = await resolveRecordIds({
    table: memberships,
    organizationId: context.organizationId,
    publicIds,
    equals: { status: MEMBERSHIP_STATUS.ACTIVE },
  });
  const unknown = publicIds.find((publicId) => !ids.has(publicId));
  if (unknown !== undefined) {
    throw fieldValidationError({
      field: 'member_ids',
      messageKey: 'errors:validation.recordReferenceNotFound',
      messageParams: { id: unknown, label: 'team member' },
    });
  }
  return publicIds.map((publicId) => ids.get(publicId)!);
}

/**
 * Bug 185 (RC15): a sale line's agreed final amount shared across the batches it drew — each batch
 * line's share in proportion to what it comes to at its MRP (GST inside), the last one taking the
 * paise left and never more than its own full price (any excess moves to the lines before it), so
 * the lines add up to the final exactly. A final above the item's full price is a 400 on
 * `items/<n>`.
 */
function shareFinalAmount(options: {
  finalAmount: number;
  draws: readonly MedicineBatchDraw[];
  medicine: BaseRecordRow;
  index: number;
}): number[] {
  const { medicine } = options;
  const full = options.draws.map(
    (draw) =>
      draw.quantity *
      paiseOf(
        unitSellingRate({
          packMrp: toAmount(draw.batch.mrp) ?? toAmount(medicine.mrp) ?? 0,
          unitsPerPack: Number(medicine.units_per_pack ?? 1),
        }),
      ),
  );
  const total = full.reduce((sum, value) => sum + value, 0);
  const agreed = paiseOf(options.finalAmount);
  if (agreed > total) {
    throw fieldValidationError({
      field: `items/${options.index}`,
      messageKey: 'errors:validation.invoiceFinalAboveFullPrice',
      messageParams: { name: String(medicine.name), full: rupees(total / 100) },
    }).withReason('final_above_full_price');
  }
  const shares = full.map((value) => (total === 0 ? 0 : Math.floor((agreed * value) / total)));
  const last = shares.length - 1;
  shares[last] = agreed - shares.slice(0, last).reduce((sum, value) => sum + value, 0);
  let excess = (shares[last] ?? 0) - (full[last] ?? 0);
  if (excess > 0) shares[last] = full[last] ?? 0;
  for (let at = last - 1; at >= 0 && excess > 0; at -= 1) {
    const moved = Math.min((full[at] ?? 0) - (shares[at] ?? 0), excess);
    shares[at] = (shares[at] ?? 0) + moved;
    excess -= moved;
  }
  return shares.map((value) => value / 100);
}

/**
 * MD5, MD19: each line's medicine taken from its unexpired batches, earliest expiry first — the
 * invoice's lines, one per batch drawn (its number and id), at the line's discount (unless sent, the
 * medicine's near-expiry discount on a batch that is near expiry and none on another, MD14), each
 * carrying the item's description.
 */
async function drawSaleLines(options: {
  items: CreateMedicalSaleInput['items'];
  context: BaseRecordWriteContext;
}): Promise<InvoiceLineInput[]> {
  const { items, context } = options;
  const ids = await resolveRecordIds({
    table: medicines,
    organizationId: context.organizationId,
    publicIds: items.map((item) => item.medicine_id),
  });
  const rows = await medicinesRepository.findLive([...ids.values()]);
  const lines: InvoiceLineInput[] = [];
  for (const [index, item] of items.entries()) {
    const medicine = rows.get(ids.get(item.medicine_id) ?? 0);
    if (!medicine) {
      throw fieldValidationError({
        field: 'items',
        messageKey: 'errors:validation.invoiceMedicineNotLive',
        messageParams: { line: index + 1 },
      });
    }
    const nearExpiryDiscount = toAmount(medicine.near_expiry_discount_percent) ?? 0;
    const draws = await drawMedicineFromBatches({ context, medicine, quantity: item.quantity });
    const finals =
      item.final_amount === undefined
        ? null
        : shareFinalAmount({ finalAmount: item.final_amount, draws, medicine, index });
    for (const [at, draw] of draws.entries()) {
      lines.push({
        medicine_id: item.medicine_id,
        quantity: draw.quantity,
        ...(finals
          ? { final_amount: finals[at] ?? 0 }
          : {
              discount_percent:
                item.discount_percent ?? (draw.batch.is_near_expiry ? nearExpiryDiscount : 0),
            }),
        description: item.description ?? null,
        batch_number: draw.batch.batch_number,
        medicine_batch_id: draw.batch.id,
      });
    }
  }
  return lines;
}

/**
 * MD19: a new sale — the prescription checked, the stock drawn by earliest expiry, the `medical`
 * invoice written through the invoice ledger (its lines, team, "Paid now" and activity entry), its
 * lines' cost frozen (bug 207), and the sale pointing at it; one transaction.
 */
async function prepareSale({
  repository,
  values,
  context,
}: {
  repository: MedicalSalesRepository;
  values: Record<string, unknown>;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const contactId = values.contact_id as number;
  await assertPrescriptionOfContact({ prescriptionId: values.patient_prescription_id, contactId });
  const memberIds = await resolveMemberIds({
    publicIds: values.member_ids as string[] | undefined,
    context,
  });
  const items = await drawSaleLines({
    items: values.items as CreateMedicalSaleInput['items'],
    context,
  });
  const invoice = await recordInvoice({
    repository: invoicesRepository,
    values: {
      type: INVOICE_TYPE.MEDICAL,
      branch_id: values.branch_id,
      contact_id: contactId,
      invoice_date: await organizationToday(context),
      overall_discount: values.overall_discount ?? 0,
      remark: values.remark ?? null,
      patient_prescription_id: values.patient_prescription_id ?? null,
      items,
      payment: values.payment as InvoicePaidNowInput | undefined,
      member_ids: memberIds,
    },
    context,
  });
  for (const key of ['items', 'overall_discount', 'member_ids', 'remark', 'payment']) {
    delete values[key];
  }
  // Bug 207 (RC16): the lines keep their cost, read while the drawn batches are still locked
  await repository.freezeLineCosts(invoice.id);
  values.invoice_id = invoice.id;
  values.sold_at = serverDate();
}

/** MD20: a sale is voided only with nothing paid on its invoice and nothing returned. */
async function assertVoidable({
  repository,
  sale,
}: {
  repository: MedicalSalesRepository;
  sale: BaseRecordRow;
}): Promise<void> {
  const invoice = await invoicesRepository.findById(sale.invoice_id as number);
  if (
    paiseOf(invoice?.paid_amount) > 0 ||
    (await invoicesRepository.hasLiveCreditNote(sale.invoice_id as number))
  ) {
    throw new ConflictError('errors:medicalSaleHasPayments').withReason('sale_has_payments');
  }
  if (await repository.hasReturns(sale.id)) {
    throw new ConflictError('errors:medicalSaleHasReturns').withReason('sale_has_returns');
  }
}

/**
 * MD20: a void puts each line back into its batch (`sign` 1) and deletes the invoice; its undo
 * takes the stock again (`sign` −1 — 409 `not_enough_stock`) and restores the invoice.
 */
async function moveSaleStock(options: {
  repository: MedicalSalesRepository;
  sale: BaseRecordRow;
  sign: 1 | -1;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { sale, sign, context } = options;
  const lines = await options.repository.findLines([sale.invoice_id as number]);
  for (const line of lines) {
    if (line.medicine_batch_id === null) continue;
    await moveMedicineBatch({
      context,
      batchId: line.medicine_batch_id,
      change: sign * line.quantity,
      name: line.name,
    });
  }
  if (sign === 1) {
    await invoicesRepository.softDelete(
      sale.invoice_id as number,
      { delete_reason: 'other', delete_note: `Sale ${saleLabel(sale)} voided` },
      context.userId,
    );
    return;
  }
  await invoicesRepository.restore(sale.invoice_id as number, context.userId);
}

/** One line coming back on a return, and what it gives back. */
interface ReturnedLine {
  line: MedicalSaleLineRow;
  quantity: number;
  paise: number;
  restocks: boolean;
}

/** What `quantity` of a line's packs come to, to the paisa. */
function sharePaise({ line, quantity }: { line: MedicalSaleLineRow; quantity: number }): number {
  return Math.round((paiseOf(line.amount) * quantity) / line.quantity);
}

/**
 * Takes off a return what the sale's earlier returns gave back too much — they were once rounded one
 * by one, a paisa over on a line with no packs left — so a sale never gives back more than it cost.
 * A line with packs still out settles its own rounding when they come back; until then it counts only
 * for what it gave beyond its whole amount.
 */
function settleOverpaid({
  lines,
  returned,
}: {
  lines: readonly MedicalSaleLineRow[];
  returned: readonly ReturnedLine[];
}): ReturnedLine[] {
  const back = new Map(returned.map((item) => [item.line.id, item]));
  let overpaid = lines.reduce((total, line) => {
    const item = back.get(line.id);
    const over = paiseOf(line.returned_amount) + (item?.paise ?? 0) - paiseOf(line.amount);
    const isAllBack = line.returned_quantity + (item?.quantity ?? 0) === line.quantity;
    return total + (isAllBack ? over : Math.max(0, over));
  }, 0);
  return returned.map((item) => {
    const taken = Math.min(item.paise, Math.max(0, overpaid));
    overpaid -= taken;
    return { ...item, paise: item.paise - taken };
  });
}

/**
 * MD21: one returned line, checked against what is left of it, and what it gives back — the amount's
 * share up to and with these packs, less what the line gave back before, so the returns of a line
 * add up to exactly its amount.
 */
function returnedLine(options: {
  line: MedicalSaleLineRow | undefined;
  invoiceItemId: string;
  quantity: number;
  restocks: boolean;
}): ReturnedLine {
  const { line, quantity } = options;
  if (!line || quantity > line.quantity - line.returned_quantity) {
    throw fieldValidationError({
      field: 'items',
      messageKey: 'errors:validation.medicalSaleReturnLine',
      messageParams: { id: options.invoiceItemId },
    });
  }
  return {
    line,
    quantity,
    paise: Math.max(
      0,
      sharePaise({ line, quantity: line.returned_quantity + quantity }) -
        paiseOf(line.returned_amount),
    ),
    restocks: options.restocks,
  };
}

/**
 * MD21: "Return from patient" — on a sale paid in full, the lines (up to what is left of each)
 * come back: the refund is their share of the amounts, a credit note on the invoice with its
 * refund payment (B16) — or, as store credit (MD33), the credit note alone and a `give` pending
 * credit the return names; packs given free alone give nothing back, so they write neither. Unused,
 * doctor-changed and wrong-item packs go back into their batch, the rest are written off.
 */
async function returnSale(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing: sale, context } = input;
  const repository = input.repository as MedicalSalesRepository;
  const body = parseWithSchema({ schema: ReturnMedicalSaleDto, data: input.input });
  // Here, not left to the refund: free packs alone give no money back, and still move stock
  await assertMoneyBranch({ branchId: sale.branch_id as number, context });
  // One return at a time per sale: what is left of each line is read under the invoice's lock.
  await invoicesRepository.lockPaidAmount(sale.invoice_id as number);
  const invoice = await invoicesRepository.findById(sale.invoice_id as number);
  // Paid in full: nothing due — what an earlier return refunded no longer counts as owed (B16).
  if (!invoice || paiseOf(invoice.due_amount) > 0) {
    throw new ConflictError('errors:medicalSaleNotPaid').withReason('sale_not_paid');
  }
  const saleLines = await repository.findLines([invoice.id]);
  const lines = new Map(saleLines.map((line) => [line.public_id, line]));
  const restocks = (MEDICAL_SALE_RESTOCKED_REASON_VALUES as readonly string[]).includes(
    body.reason,
  );
  const returned = settleOverpaid({
    lines: saleLines,
    returned: body.items.map((item) =>
      returnedLine({
        line: lines.get(item.invoice_item_id),
        invoiceItemId: item.invoice_item_id,
        quantity: item.quantity,
        restocks,
      }),
    ),
  });
  const totalPaise = returned.reduce((total, item) => total + item.paise, 0);
  const reason = `Sale ${saleLabel(sale)} returned: ${body.reason}`;
  const storeCredit = body.refund_mode === MEDICAL_SALE_REFUND_MODE.CREDIT;
  const givesMoneyBack = totalPaise > 0;
  const creditNote = givesMoneyBack
    ? await recordCreditNote({
        context,
        invoice,
        amount: totalPaise / 100,
        reason,
        splits: storeCredit ? null : [{ mode: body.refund_mode, amount: totalPaise / 100 }],
        note: body.note ?? null,
      })
    : null;
  const pendingCredit =
    givesMoneyBack && storeCredit
      ? await recordStoreCredit({
          context,
          contactId: sale.contact_id as number,
          amount: totalPaise / 100,
          reason: `Store credit — ${reason}`,
          note: body.note ?? null,
        })
      : null;
  await repository.insertReturn({
    values: {
      organization_id: context.organizationId,
      medical_sale_id: sale.id,
      reason: body.reason,
      refund_mode: body.refund_mode,
      note: body.note ?? null,
      amount: (totalPaise / 100).toFixed(2),
      invoice_credit_note_id: creditNote?.id ?? null,
      pending_credit_id: pendingCredit?.id ?? null,
      returned_by_membership_id: await findMembershipIdOfUser({
        organizationId: context.organizationId,
        userId: context.userId,
      }),
      created_by_user_id: context.userId,
    },
    items: returned.map((item) => ({
      invoice_item_id: item.line.id,
      quantity: item.quantity,
      amount: (item.paise / 100).toFixed(2),
      is_restocked: item.restocks,
    })),
  });
  for (const item of returned) {
    if (!item.restocks || item.line.medicine_batch_id === null) continue;
    await moveMedicineBatch({
      context,
      batchId: item.line.medicine_batch_id,
      change: item.quantity,
      name: item.line.name,
    });
  }
  return sale;
}

/** The 409 of a return undone already (RC9). */
function returnUndoneConflict(): ConflictError {
  return new ConflictError('errors:medicalSaleReturnUndone').withReason('return_undone');
}

/**
 * RC9: a store-credit return's credit goes with it — only while none of it was used (a 409
 * `credit_settled`); its credit note with it.
 */
async function takeBackStoreCredit(options: {
  creditId: number;
  creditNoteId: number | null;
  note: string;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { context } = options;
  const credit = await pendingCreditsRepository.findById(options.creditId, { forUpdate: true });
  if (credit && paiseOf(credit.settled_amount) > 0) {
    throw new ConflictError('errors:pendingCreditSettled').withReason('credit_settled');
  }
  const removal = { delete_reason: 'other', delete_note: options.note };
  if (credit) await pendingCreditsRepository.softDelete(credit.id, removal, context.userId);
  if (options.creditNoteId !== null) {
    await creditNotesRepository.softDelete(options.creditNoteId, removal, context.userId);
  }
}

/**
 * RC9 (bug 148): "Undo return" — a return taken back whole, in one transaction: its restocked packs
 * leave their batches again (sold since is a 409 `not_enough_stock`), its money comes back (the
 * refund deleted on its open day, reversed today when its day is closed, or the store credit taken
 * back — a 409 `credit_settled` once any is used), and the return is marked undone, so no reader
 * counts it. Serialized with returns and other undos by the sale's and the invoice's locks; an
 * undone return is a 409 `return_undone`. Lock order: the return row, then its refund payment or
 * its store credit `FOR UPDATE`, then the invoice — payment row, then pending credit, then bills, as
 * every money write takes them.
 */
async function undoReturn(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing: sale, context } = input;
  const repository = input.repository as MedicalSalesRepository;
  const { medical_sale_return_id: returnPublicId, ...rest } = input.input;
  const body = parseWithSchema({ schema: UndoMedicalSaleReturnDto, data: rest });
  await assertMoneyBranch({ branchId: sale.branch_id as number, context });
  const returned = await repository.lockReturn({
    saleId: sale.id,
    publicId: String(returnPublicId),
  });
  if (!returned) throw new NotFoundError('Medical sale return');
  if (returned.deleted_at !== null) throw returnUndoneConflict();
  // Lock order (payment row, then pending credit, then invoices): a refund return's payment, or a
  // store-credit return's credit, before the bill
  const refund =
    returned.pending_credit_id === null && returned.invoice_credit_note_id !== null
      ? await paymentsRepository.lockRefundOfCreditNote(returned.invoice_credit_note_id)
      : null;
  if (returned.pending_credit_id !== null) {
    await pendingCreditsRepository.findById(returned.pending_credit_id, { forUpdate: true });
  }
  // The lock a return takes: a return and an undo of one sale run one after the other
  await invoicesRepository.lockPaidAmount(sale.invoice_id as number);
  for (const line of await repository.findReturnedLines(returned.id)) {
    if (!line.is_restocked || line.medicine_batch_id === null) continue;
    await moveMedicineBatch({
      context,
      batchId: line.medicine_batch_id,
      change: -line.quantity,
      name: line.name,
    });
  }
  const note = `Sale ${saleLabel(sale)} return undone: ${body.reason}${
    body.note === undefined ? '' : ` — ${body.note}`
  }`.slice(0, 280);
  if (returned.pending_credit_id !== null) {
    await takeBackStoreCredit({
      creditId: returned.pending_credit_id,
      creditNoteId: returned.invoice_credit_note_id,
      note,
      context,
    });
  } else if (returned.invoice_credit_note_id !== null) {
    await takeBackReturnRefund({
      context,
      creditNoteId: returned.invoice_credit_note_id,
      refund,
      note,
    });
  }
  const marked = await repository.markReturnUndone({
    id: returned.id,
    reason: body.reason,
    note: body.note ?? null,
    userId: context.userId,
  });
  if (!marked) throw returnUndoneConflict();
  return sale;
}

/** A sold line as a page shows it (11.H.6). */
function lineOutput(line: MedicalSaleLineRow): Record<string, unknown> {
  return {
    invoice_item_id: line.public_id,
    medicine_id: line.medicine_id,
    name: line.name,
    description: line.description,
    pack_size: line.pack_size,
    hsn_code: line.hsn_code,
    units_per_pack: line.units_per_pack ?? 1,
    batch_number: line.batch_number,
    expiry_month: line.expiry_month?.slice(0, 7) ?? null,
    quantity: line.quantity,
    rate: toAmount(line.rate) ?? 0,
    discount_percent: toAmount(line.discount_percent) ?? 0,
    final_amount: line.final_amount === null ? null : (toAmount(line.final_amount) ?? 0),
    amount: toAmount(line.amount) ?? 0,
    returned_quantity: line.returned_quantity,
  };
}

/** MD21: a live sale's status — returned (any live return), else paid or unpaid by its invoice's due. */
function liveStatus({
  hasReturns,
  dueAmount,
}: {
  hasReturns: boolean;
  dueAmount: unknown;
}): string {
  if (hasReturns) return MEDICAL_SALE_STATUS.RETURNED;
  return paiseOf(dueAmount) <= 0 ? MEDICAL_SALE_STATUS.PAID : MEDICAL_SALE_STATUS.UNPAID;
}

/** The invoice, lines, team, returns, margin and status of a page's sales (11.H.6). */
async function decorateSales(options: {
  repository: MedicalSalesRepository;
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, outputs, context } = options;
  const rows = await repository.findByPublicIds({
    organizationId: context.organizationId,
    publicIds: outputs.map((output) => String(output.id)),
  });
  const invoiceIds = rows.map((row) => row.invoice_id as number);
  const invoiceRows = await repository.findInvoices(invoiceIds);
  const lines = await repository.findLines(invoiceIds);
  const members = await repository.findMemberIds(invoiceIds);
  const { returns, items } = await repository.findReturns(rows.map((row) => row.id));
  for (const output of outputs) {
    const row = rows.find((candidate) => candidate.public_id === output.id);
    if (!row) continue;
    const invoiceId = row.invoice_id as number;
    const invoice = invoiceRows.get(invoiceId);
    const own = lines.filter((line) => line.invoice_id === invoiceId);
    const saleReturns = returns.filter((entry) => entry.medical_sale_id === row.id);
    // RC9: an undone return stays in the list, marked; only live ones count
    const ownReturns = saleReturns.filter((entry) => entry.undone_at === null);
    // RC17: live returns take their share out — the money they gave back, and the cost of the packs
    // that went back on the shelf (a written-off pack stays a cost); an undone return counts for nothing
    const salePaise = own.reduce(
      (total, line) => total + paiseOf(line.amount) - paiseOf(line.returned_amount),
      0,
    );
    const costPaise = own.reduce(
      // The batch's purchase rate is a pack's; the line counts units (change-pharmacy-record-fields D5)
      (total, line) =>
        total +
        Math.round(
          (paiseOf(line.purchase_rate) * (line.quantity - line.restocked_quantity)) /
            (line.units_per_pack ?? 1),
        ),
      0,
    );
    output.invoice = invoice
      ? {
          id: invoice.id,
          invoice_number: invoice.invoice_number,
          total: toAmount(invoice.total) ?? 0,
          paid_amount: toAmount(invoice.paid_amount) ?? 0,
          due_amount: toAmount(invoice.due_amount) ?? 0,
          payment_status: invoice.payment_status,
        }
      : null;
    output.remark = invoice?.remark ?? null;
    output.items = own.map(lineOutput);
    output.member_ids = members.get(invoiceId) ?? [];
    output.returns = saleReturns.map(
      ({ medical_sale_id: _sale, key, amount, created_at, undone_at, ...entry }) => ({
        ...entry,
        undone_at: undone_at?.toISOString() ?? null,
        amount: toAmount(amount) ?? 0,
        items: items
          .filter((item) => item.medical_sale_return_id === key)
          .map(({ medical_sale_return_id: _return, amount: itemAmount, ...item }) => ({
            ...item,
            amount: toAmount(itemAmount) ?? 0,
          })),
        created_at: created_at.toISOString(),
      }),
    );
    output.returned_amount =
      ownReturns.reduce((total, entry) => total + paiseOf(entry.amount), 0) / 100;
    output.margin_amount = (salePaise - costPaise) / 100;
    output.margin_percent =
      salePaise > 0 ? Math.round(((salePaise - costPaise) / salePaise) * 10000) / 100 : null;
    if (row.deleted_at === null) {
      output.status = liveStatus({
        hasReturns: ownReturns.length > 0,
        dueAmount: invoice?.due_amount,
      });
    }
  }
  await attachBilledContacts({ outputs, organizationId: context.organizationId });
}

/**
 * MD25 — "Send payment reminders": who owes on live sales, one row per buyer (their contact and
 * patient file, the total due, the sales still due oldest first), largest due first; `meta.summary`
 * counts every buyer the filters match, beyond the `limit` (bug 211).
 */
async function listDues({
  repository,
  collection,
}: {
  repository: MedicalSalesRepository;
  collection: BaseRecordCollectionInput;
}): Promise<BaseRecordCollectionPage> {
  const query = parseWithSchema({ schema: medicalSaleDuesQueryDto, data: collection.input });
  const page = await repository.findDues({
    organizationId: collection.context.organizationId,
    q: query.q,
    createdFrom: query.created_from === undefined ? undefined : new Date(query.created_from),
    createdTo: query.created_to === undefined ? undefined : new Date(query.created_to),
    branchScope: await collection.branchScope(
      query.branch_id === undefined ? undefined : splitRecordIds(query.branch_id),
    ),
    limit: query.limit,
  });
  const outputs: Record<string, unknown>[] = page.rows.map((row) => ({
    contact: { id: row.contact_id },
    due_total: toAmount(row.due_total) ?? 0,
    sale_count: row.sale_count,
    sales: row.sales.map((sale) => ({
      id: sale.id,
      sale_number: sale.sale_number,
      due_amount: toAmount(String(sale.due_amount)) ?? 0,
      sold_at: new Date(sale.sold_at).toISOString(),
    })),
    oldest_sold_at: new Date(row.oldest_sold_at).toISOString(),
  }));
  await attachBilledContacts({ outputs, organizationId: collection.context.organizationId });
  return new BaseRecordCollectionPage({
    data: outputs,
    meta: {
      summary: {
        customer_count: page.customer_count,
        due_total: toAmount(page.due_total) ?? 0,
      },
    },
  });
}

/**
 * The medical sale rules (launch ROUTE #153, routes-final 11.H, MD19–MD21): a sale through the
 * invoice ledger with its stock, the void and its undo, the return, and what a page reads.
 *
 * @remarks
 * - **Algorithm:** a create checks the prescription (an approved one of the buyer's file, filled
 *   once — the unique index), draws each medicine from its unexpired batches (MD5) and writes the
 *   `medical` invoice with one line per batch, "Paid now" and its team (MD7, MD19) before the sale
 *   row. A void needs nothing paid and nothing returned; it puts the stock back and deletes the
 *   invoice; the undo takes the stock again and restores the invoice. The `returns` action refunds
 *   the returned lines' share through a credit note and restocks or writes them off (MD21); the
 *   `undo_return` action takes one back whole — stock, money and mark together (RC9). Every
 *   read adds the buyer, the invoice, its lines and team, the returns, the margin and the status.
 *   The `dues` view groups the live sales still due by buyer, largest first (MD25).
 * - **Failure modes:** `ValidationError` on `items`, `member_ids`, `patient_prescription_id`;
 *   `ConflictError` `not_enough_stock`, `prescription_filled`, `day_closed`, `more_than_due`,
 *   `sale_has_payments`, `sale_has_returns`, `sale_not_paid`, `more_than_paid`, `return_undone`,
 *   `credit_settled`; `NotFoundError` (a return not of this sale).
 */
export function createMedicalSalesRules(repository: MedicalSalesRepository): BaseRecordRules {
  return {
    prepareCreate: (values, context) => prepareSale({ repository, values, context }),
    prepareRemove: async (existing, context) => {
      await assertMoneyBranch({ branchId: existing.branch_id as number, context });
      await assertVoidable({ repository, sale: existing });
      await moveSaleStock({ repository, sale: existing, sign: 1, context });
    },
    prepareRestore: async (deleted, context) => {
      await assertMoneyBranch({ branchId: deleted.branch_id as number, context });
      await moveSaleStock({ repository, sale: deleted, sign: -1, context });
    },
    actions: { returns: returnSale, undo_return: undoReturn },
    decorate: (outputs, context) => decorateSales({ repository, outputs, context }),
    collectionViews: { dues: (collection) => listDues({ repository, collection }) },
  };
}
