import {
  type BaseRecordRow,
  resolveRecordIds,
  resolveRecordPublicIds,
} from '@/domains/app/base-record.repository.js';
import type {
  BaseRecordActionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { computeInvoiceAmounts } from '@/domains/app/sub-domains/billing/invoices/invoices.amounts.js';
import {
  MEDICINE_DEFAULT_GST_PERCENT,
  MEDICINE_QUANTITY_MAX,
} from '@/domains/app/sub-domains/medical/medicines/medicines.constants.js';
import { MedicinesRepository } from '@/domains/app/sub-domains/medical/medicines/medicines.repository.js';
import { medicines } from '@/domains/app/sub-domains/medical/medicines/medicines.schema.js';
import {
  moveMedicineBatch,
  packCost,
} from '@/domains/app/sub-domains/medical/medicines/medicines.stock.js';
import { applySupplierCredits } from '@/domains/app/sub-domains/medical/suppliers/supplier-credits/supplier-credits.ledger.js';
import { SuppliersRepository } from '@/domains/app/sub-domains/medical/suppliers/suppliers.repository.js';
import { organizationToday } from '@/domains/app/sub-domains/patients/patients.rules.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import {
  assertRecordNotChangedSince,
  paiseOf,
  takeAsListed,
  toAmount,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  MEDICAL_PURCHASE_ORDER_DEFAULT_EXPIRY_MONTHS,
  MEDICAL_PURCHASE_ORDER_ITEMS_MAX,
  MEDICAL_PURCHASE_ORDER_STAGE,
} from './medical-purchase-orders.constants.js';
import {
  type MedicalPurchaseOrderItemInput,
  ReceiveMedicalPurchaseOrderDto,
} from './medical-purchase-orders.dto.js';
import type {
  MedicalPurchaseOrderItemRow,
  MedicalPurchaseOrderItemValues,
  MedicalPurchaseOrdersRepository,
} from './medical-purchase-orders.repository.js';
import {
  purchaseGstSummary,
  purchaseGstSummaryExport,
} from './medical-purchase-orders.gst-summary.js';
import { medical_purchase_orders } from './medical-purchase-orders.schema.js';
import { serverDate } from '@/shared/utils/infrastructure/server-clock.util.js';

const medicinesRepository = new MedicinesRepository();
const suppliersRepository = new SuppliersRepository();

/** The lines a save writes after its order row (MD15) — set by `prepare*`, read by `afterWrite`. */
const pendingLines = new WeakMap<BaseRecordWriteContext, MedicalPurchaseOrderItemValues[]>();

/** MD15: a received order is read-only — a 409 `transition_not_allowed`. */
function assertNotReceived({
  existing,
  action,
}: {
  existing: BaseRecordRow;
  action: string;
}): void {
  if (existing.stage === MEDICAL_PURCHASE_ORDER_STAGE.RECEIVED) {
    throw new ConflictError('errors:recordTransitionNotAllowed', {
      action,
      status: MEDICAL_PURCHASE_ORDER_STAGE.RECEIVED,
    }).withReason('transition_not_allowed');
  }
}

/** An order date is not after the organization's today — else a 400 `order_date`. */
async function assertOrderDate({
  date,
  context,
}: {
  date: unknown;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (typeof date === 'string' && date > (await organizationToday(context))) {
    throw fieldValidationError({
      field: 'order_date',
      messageKey: 'errors:validation.medicalPurchaseOrderDateInFuture',
    });
  }
}

/**
 * MD15: "add as typed" — the live medicine of that name, else a quick one at MRP 0 with the
 * supplier's first manufacturer, the line's cost of a pack (GST included, MS7) its supplier price.
 */
async function quickMedicineId(options: {
  name: string;
  supplierId: number;
  rate: string;
  context: BaseRecordWriteContext;
}): Promise<number> {
  const { name, supplierId, context } = options;
  const medicine = await medicinesRepository.findOrInsert({
    find: () =>
      medicinesRepository.findLiveIdByName({ organizationId: context.organizationId, name }),
    values: async () => ({
      organization_id: context.organizationId,
      name,
      is_quick: true,
      mrp: '0.00',
      manufacturer_id: await suppliersRepository.findFirstManufacturerId(supplierId),
      created_by_user_id: context.userId,
      updated_by_user_id: context.userId,
    }),
  });
  if (medicine.isNew) {
    await medicinesRepository.upsertPrice({
      medicineId: medicine.id,
      supplierId,
      organizationId: context.organizationId,
      rate: options.rate,
    });
  }
  return medicine.id;
}

/** A line's money as stored — rupees with two decimals. */
interface PurchaseLineMoney {
  rate: string;
  taxable_amount: string;
  gst_amount: string;
  amount: string;
}

/**
 * PG4: a purchase line's amounts — the invoice calculation with no discount: inclusive, taxable =
 * quantity × rate ÷ (1 + GST ÷ 100) and GST the rest (the amount is quantity × rate); exclusive,
 * GST on top of quantity × rate. Rounded per line to the paisa.
 */
function purchaseLineMoney(options: {
  quantity: number;
  rate: number;
  gstPercent: number;
  isGstInclusive: boolean;
}): PurchaseLineMoney {
  const [line] = computeInvoiceAmounts({
    lines: [
      {
        quantity: options.quantity,
        rate: options.rate,
        discountPercent: 0,
        gstPercent: options.gstPercent,
        isGstInclusive: options.isGstInclusive,
      },
    ],
    overallDiscount: 0,
  }).lines;
  return {
    rate: options.rate.toFixed(2),
    taxable_amount: (line?.taxableAmount ?? 0).toFixed(2),
    gst_amount: (line?.gstAmount ?? 0).toFixed(2),
    amount: (line?.amount ?? 0).toFixed(2),
  };
}

/** The GST an order was made with: on top of its rates or inside them, and each medicine's first line. */
interface OrderGst {
  isInclusive: boolean;
  byMedicine: ReadonlyMap<number, { percent: number; isInclusive: boolean }>;
}

/**
 * MS10 (fix-medicine-stock-returns): the GST goods that were not ordered take from their order — on
 * top when every ordered line has it on top, else inside the rate (as the order's form reads it),
 * and all of the ordered line's GST for a medicine that is on the order.
 */
function orderGst(lines: readonly MedicalPurchaseOrderItemRow[]): OrderGst {
  return {
    isInclusive: lines.length === 0 || lines.some((line) => line.is_gst_inclusive),
    // The first line of a medicine wins, as the form fills it in
    byMedicine: new Map(
      [...lines]
        .reverse()
        .map((line) => [
          line.medicine_id,
          { percent: line.gst_percent, isInclusive: line.is_gst_inclusive },
        ]),
    ),
  };
}

/**
 * MD15, PG3–PG5: a save's lines — each medicine live here (or added as typed; one the saved order
 * already names stays, deleted since or not — receiving it brings it back), its GST rate the one
 * sent or else the medicine's, inclusive unless sent otherwise, its amounts the invoice
 * calculation's. A line not ordered takes both from its order first (MS10).
 */
async function resolveLines(options: {
  items: readonly MedicalPurchaseOrderItemInput[];
  supplierId: number;
  /** The medicines of the saved order's lines, on a change. */
  keptMedicineIds?: readonly number[];
  /** The GST of a line that sends none (MS10) — a line not ordered takes its order's. */
  gst?: OrderGst;
  context: BaseRecordWriteContext;
}): Promise<MedicalPurchaseOrderItemValues[]> {
  const { items, context } = options;
  const isInclusive = (line: { item: MedicalPurchaseOrderItemInput; medicineId?: number }) =>
    line.item.is_gst_inclusive ??
    (line.medicineId === undefined
      ? undefined
      : options.gst?.byMedicine.get(line.medicineId)?.isInclusive) ??
    options.gst?.isInclusive ??
    true;
  const ids = await resolveRecordIds({
    table: medicines,
    organizationId: context.organizationId,
    publicIds: items.flatMap((item) => (item.medicine_id === undefined ? [] : [item.medicine_id])),
  });
  const { keptMedicineIds = [] } = options;
  const kept = await resolveRecordPublicIds({ table: medicines, ids: keptMedicineIds });
  const keptIds = new Map([...kept].map(([id, publicId]) => [publicId, id]));
  const isKept = takeAsListed(keptMedicineIds.map((id) => kept.get(id)));
  const listedId = (publicId: string): number | undefined => {
    const live = ids.get(publicId);
    if (live !== undefined) return live;
    return isKept(publicId) ? keptIds.get(publicId) : undefined;
  };
  const medicineIds: number[] = [];
  for (const [index, item] of items.entries()) {
    const medicineId =
      item.medicine_id === undefined
        ? await quickMedicineId({
            name: item.new_medicine_name!,
            supplierId: options.supplierId,
            rate: packCost({
              rate: item.rate,
              gstPercent: item.gst_percent ?? MEDICINE_DEFAULT_GST_PERCENT,
              isGstInclusive: isInclusive({ item }),
            }).toFixed(2),
            context,
          })
        : listedId(item.medicine_id);
    if (medicineId === undefined) {
      throw fieldValidationError({
        field: 'items',
        messageKey: 'errors:validation.invoiceMedicineNotLive',
        messageParams: { line: index + 1 },
      });
    }
    medicineIds.push(medicineId);
  }
  const named = await medicinesRepository.findAny(medicineIds);
  return items.map((item, index) => {
    const medicineId = medicineIds[index] as number;
    const gstPercent =
      item.gst_percent ??
      options.gst?.byMedicine.get(medicineId)?.percent ??
      Number(named.get(medicineId)?.gst_percent ?? MEDICINE_DEFAULT_GST_PERCENT);
    const isGstInclusive = isInclusive({ item, medicineId });
    return {
      line_number: index + 1,
      medicine_id: medicineId,
      quantity: item.quantity,
      free_quantity: item.free_quantity ?? 0,
      mrp: item.mrp == null ? null : item.mrp.toFixed(2),
      gst_percent: gstPercent,
      is_gst_inclusive: isGstInclusive,
      ...purchaseLineMoney({
        quantity: item.quantity,
        rate: item.rate,
        gstPercent,
        isGstInclusive,
      }),
    };
  });
}

/** An order's three totals in paise — what its counted lines come to (PG7). */
interface OrderTotalsPaise {
  taxable: number;
  gst: number;
  amount: number;
}

/** What a list of lines comes to, in paise. */
function totalsOf(lines: readonly PurchaseLineMoney[]): OrderTotalsPaise {
  return lines.reduce<OrderTotalsPaise>(
    (totals, line) => ({
      taxable: totals.taxable + paiseOf(line.taxable_amount),
      gst: totals.gst + paiseOf(line.gst_amount),
      amount: totals.amount + paiseOf(line.amount),
    }),
    { taxable: 0, gst: 0, amount: 0 },
  );
}

/** PG7: the totals an order row stores — `total = taxable_total + gst_total`. */
function totalsValues(totals: OrderTotalsPaise): Record<string, string> {
  return {
    total: (totals.amount / 100).toFixed(2),
    taxable_total: (totals.taxable / 100).toFixed(2),
    gst_total: (totals.gst / 100).toFixed(2),
  };
}

/**
 * LE8: an order that can be saved can be received — a medicine's lines arrive in one batch unless
 * told otherwise, so together, free packs included, they are at most what a batch holds.
 */
function assertPacksFitBatches(lines: readonly MedicalPurchaseOrderItemValues[]): void {
  const packs = new Map<number, number>();
  for (const line of lines) {
    const total = (packs.get(line.medicine_id) ?? 0) + line.quantity + line.free_quantity;
    if (total > MEDICINE_QUANTITY_MAX) {
      throw fieldValidationError({
        field: 'items',
        messageKey: 'errors:validation.medicalPurchaseOrderLinePacks',
      });
    }
    packs.set(line.medicine_id, total);
  }
}

/** Plans a save's lines and the order's totals (its lines', PG7), kept for `afterWrite`. */
async function holdLines(options: {
  values: Record<string, unknown>;
  supplierId: number;
  /** The saved order's lines, on a change. */
  keptLines?: readonly MedicalPurchaseOrderItemRow[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { values, keptLines = [], context } = options;
  const items = values.items as MedicalPurchaseOrderItemInput[] | undefined;
  delete values.items;
  if (items === undefined) return;
  await medicinesRepository.markCostsWithGst();
  const lines = await resolveLines({
    items,
    supplierId: options.supplierId,
    keptMedicineIds: keptLines.map((line) => line.medicine_id),
    context,
  });
  assertPacksFitBatches(lines);
  Object.assign(values, totalsValues(totalsOf(lines)));
  pendingLines.set(context, lines);
}

/** `2026-10-08` + 24 months → `2028-10-01` (a received line's default expiry, MD16). */
function defaultExpiryMonth(orderDate: string): string {
  const year = Number(orderDate.slice(0, 4));
  const month = Number(orderDate.slice(5, 7)) - 1 + MEDICAL_PURCHASE_ORDER_DEFAULT_EXPIRY_MONTHS;
  return `${year + Math.floor(month / 12)}-${String((month % 12) + 1).padStart(2, '0')}-01`;
}

/**
 * MD16: one received line goes into its batch — a new one, or the medicine's batch of that number
 * (another expiry is a 409 `record_already_exists`), its rate now what a pack of this line cost,
 * GST included (MS7), and its MRP the line's when the line has one (D8) — and adds the packs that came (free ones included,
 * feat-short-delivery), as units (× the medicine's units per pack, D5); the supplier's price
 * follows. Returns the batch id.
 */
async function receiveLine(options: {
  order: BaseRecordRow;
  line: MedicalPurchaseOrderItemRow;
  batchNumber: string;
  expiryMonth: string;
  mrp: string | null;
  /** The packs that came, free ones included (feat-short-delivery). */
  packs: number;
  context: BaseRecordWriteContext;
}): Promise<number> {
  const { order, line, context } = options;
  const supplierId = order.supplier_id as number;
  const cost = packCost({
    rate: Number(line.rate),
    gstPercent: line.gst_percent,
    isGstInclusive: line.is_gst_inclusive,
  }).toFixed(2);
  const details = {
    purchase_rate: cost,
    supplier_id: supplierId,
    medical_purchase_order_id: order.id,
    ...(options.mrp === null ? {} : { mrp: options.mrp }),
  };
  const byNumber = { medicineId: line.medicine_id, batchNumber: options.batchNumber };
  let existing = await medicinesRepository.findBatchByNumber(byNumber);
  const added = existing
    ? null
    : await medicinesRepository.insertBatch({
        ...details,
        medicine_id: line.medicine_id,
        organization_id: context.organizationId,
        batch_number: options.batchNumber,
        expiry_month: options.expiryMonth,
        created_by_user_id: context.userId,
      });
  // Another delivery added the same batch at this moment: this one joins it
  if (!(existing || added)) existing = await medicinesRepository.findBatchByNumber(byNumber);
  const batch = added ?? existing;
  if (!batch || batch.expiry_month !== options.expiryMonth) {
    throw new ConflictError('errors:medicineBatchNumberTaken', {
      batch_number: options.batchNumber,
    }).withReason('record_already_exists');
  }
  const batchId = batch.id;
  if (!added) {
    await medicinesRepository.updateBatch({ id: batchId, values: details, userId: context.userId });
  }
  // Deleted since the order too: the packs that came bring it back, counted in its units.
  const medicine = await medicinesRepository.findById(line.medicine_id, { includeDeleted: true });
  const unitsPerPack = Number(medicine?.units_per_pack ?? 1);
  await moveMedicineBatch({
    context,
    batchId,
    change: options.packs * unitsPerPack,
  });
  await medicinesRepository.upsertPrice({
    medicineId: line.medicine_id,
    supplierId,
    organizationId: context.organizationId,
    rate: cost,
  });
  return batchId;
}

/** How one line arrived — ticked or not, its batch, expiry and MRP as sent (defaults otherwise). */
interface ReceivedLineChoice {
  is_received?: boolean | undefined;
  received_quantity?: number | undefined;
  received_free_quantity?: number | undefined;
  batch_number?: string | undefined;
  expiry_month?: string | undefined;
  mrp?: number | null | undefined;
}

/**
 * feat-short-delivery SD4, SD7: what came of one ordered line — the packs and free packs sent, else
 * what was ordered; more than ordered is a 400 `items` (an unexpected line takes the extra).
 */
function receivedPacks(options: {
  line: MedicalPurchaseOrderItemRow;
  choice: ReceivedLineChoice | undefined;
}): { quantity: number; freeQuantity: number } {
  const { line, choice } = options;
  const quantity = choice?.received_quantity ?? line.quantity;
  const freeQuantity = choice?.received_free_quantity ?? line.free_quantity;
  if (quantity > line.quantity || freeQuantity > line.free_quantity) {
    throw fieldValidationError({
      field: 'items',
      messageKey: 'errors:validation.medicalPurchaseOrderReceivedOverOrdered',
      messageParams: { id: line.public_id },
    });
  }
  return { quantity, freeQuantity };
}

/**
 * MD16, feat-short-delivery: one line of a receive — ticked (default) it goes into its batch
 * (number default `NEW-<order number>`, expiry default 24 months on) with the packs that came
 * (SD4; what was ordered unless sent), and it now comes to what arrived (SD6 — received × rate by
 * the invoice calculation); nothing that came (0 + 0) is not received (SD8). Either way the line
 * records how it arrived. Returns what it adds to the totals — nothing when not received.
 */
async function receiveOrderLine(options: {
  repository: MedicalPurchaseOrdersRepository;
  order: BaseRecordRow;
  line: MedicalPurchaseOrderItemRow;
  choice: ReceivedLineChoice | undefined;
  context: BaseRecordWriteContext;
}): Promise<PurchaseLineMoney | null> {
  const { repository, order, line, choice, context } = options;
  const packs = receivedPacks({ line, choice });
  const isReceived = (choice?.is_received ?? true) && packs.quantity + packs.freeQuantity > 0;
  const batchNumber = choice?.batch_number ?? `NEW-${Number(order.purchase_order_number)}`;
  const expiryMonth =
    choice?.expiry_month === undefined
      ? defaultExpiryMonth(String(order.order_date))
      : `${choice.expiry_month}-01`;
  const mrp = choice?.mrp === undefined ? line.mrp : (choice.mrp?.toFixed(2) ?? null);
  const batchId = isReceived
    ? await receiveLine({
        order,
        line,
        batchNumber,
        expiryMonth,
        mrp,
        packs: packs.quantity + packs.freeQuantity,
        context,
      })
    : null;
  const money = isReceived
    ? purchaseLineMoney({
        quantity: packs.quantity,
        rate: Number(line.rate),
        gstPercent: line.gst_percent,
        isGstInclusive: line.is_gst_inclusive,
      })
    : null;
  await repository.markItemReceived({
    id: line.id,
    isReceived,
    received:
      money === null
        ? null
        : {
            quantity: packs.quantity,
            freeQuantity: packs.freeQuantity,
            money: {
              amount: money.amount,
              taxable_amount: money.taxable_amount,
              gst_amount: money.gst_amount,
            },
          },
    batchNumber: isReceived ? batchNumber : null,
    expiryMonth: isReceived ? expiryMonth : null,
    mrp,
    medicineBatchId: batchId,
  });
  return money;
}

/**
 * MD26: goods that came but were not ordered — added after the order's last line (a listed
 * medicine, or a quick one added as typed), with the order's GST (MS10), the order holding at most
 * 50 lines.
 */
async function addUnorderedLines(options: {
  repository: MedicalPurchaseOrdersRepository;
  order: BaseRecordRow;
  ordered: readonly MedicalPurchaseOrderItemRow[];
  items: readonly MedicalPurchaseOrderItemInput[];
  context: BaseRecordWriteContext;
}): Promise<MedicalPurchaseOrderItemRow[]> {
  const { repository, order, ordered, items, context } = options;
  if (items.length === 0) return [];
  if (ordered.length + items.length > MEDICAL_PURCHASE_ORDER_ITEMS_MAX) {
    throw fieldValidationError({
      field: 'items',
      messageKey: 'errors:validation.medicalPurchaseOrderTooManyLines',
      messageParams: { max: MEDICAL_PURCHASE_ORDER_ITEMS_MAX },
    });
  }
  const lines = await resolveLines({
    items,
    supplierId: order.supplier_id as number,
    gst: orderGst(ordered),
    context,
  });
  const lastLineNumber = ordered.at(-1)?.line_number ?? 0;
  return repository.insertItems({
    orderId: order.id,
    organizationId: context.organizationId,
    lines: lines.map((line, index) => ({
      ...line,
      line_number: lastLineNumber + index + 1,
    })),
  });
}

/**
 * MD16, MD26: "Receive goods" — each ordered line ticked (default) goes into its batch, and goods
 * that came but were not ordered become received lines of the order; the order is received, its
 * total the received lines', the bill number may come with the goods, and the supplier's open
 * credits are applied. An order changed since it was opened is a 409 `record_changed` (MS11).
 */
async function receiveOrder(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing: order, context } = input;
  const repository = input.repository as MedicalPurchaseOrdersRepository;
  assertNotReceived({ existing: order, action: 'receive' });
  const body = parseWithSchema({ schema: ReceiveMedicalPurchaseOrderDto, data: input.input });
  // MS11: a receive of an order someone changed since it was opened is refused, never guessed
  await assertRecordNotChangedSince({
    row: { updated_at: order.updated_at, updated_by_user_id: null },
    expected: body.expected_updated_at,
    resolveUserPublicId: () => Promise.resolve(null),
  });
  await medicinesRepository.markCostsWithGst();
  const lines = await repository.lockItems(order.id);
  const sent = new Map<string, ReceivedLineChoice>();
  const unordered: (MedicalPurchaseOrderItemInput & ReceivedLineChoice)[] = [];
  for (const item of body.items ?? []) {
    if ('id' in item) sent.set(item.id, item);
    else unordered.push(item);
  }
  // A save replaces the lines, so an id that is gone is a change too (a page that sends no version)
  if ([...sent.keys()].some((id) => !lines.some((line) => line.public_id === id))) {
    throw new ConflictError('errors:medicalPurchaseOrderChanged').withReason('record_changed');
  }
  const added = await addUnorderedLines({
    repository,
    order,
    ordered: lines,
    items: unordered,
    context,
  });
  const arriving = [
    ...lines.map((line) => ({ line, choice: sent.get(line.public_id) })),
    ...added.map((line, index) => ({ line, choice: { ...unordered[index], is_received: true } })),
  ];
  await medicinesRepository.lockForReceipt([
    ...new Set(arriving.map(({ line }) => line.medicine_id)),
  ]);
  const received: PurchaseLineMoney[] = [];
  for (const { line, choice } of arriving) {
    const money = await receiveOrderLine({ repository, order, line, choice, context });
    if (money !== null) received.push(money);
  }
  // SD8: free packs alone are a delivery too — of ₹0
  if (received.length === 0) {
    throw fieldValidationError({
      field: 'items',
      messageKey: 'errors:validation.medicalPurchaseOrderNothingReceived',
    });
  }
  const totals = totalsOf(received);
  const updated = await repository.update(
    order.id,
    {
      stage: MEDICAL_PURCHASE_ORDER_STAGE.RECEIVED,
      received_at: serverDate(),
      ...totalsValues(totals),
      ...(body.supplier_bill_number === undefined
        ? {}
        : { supplier_bill_number: body.supplier_bill_number }),
      ...(body.note === undefined ? {} : { note: body.note }),
    },
    context.userId,
  );
  await applySupplierCredits({ context, supplierId: order.supplier_id as number });
  return (await repository.findById(order.id)) ?? updated ?? order;
}

/** The lines, their counts and the supplier (name, phone, GSTIN — MD30 (c)) of a page's orders (11.E.6). */
async function decorateOrders(options: {
  repository: MedicalPurchaseOrdersRepository;
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, outputs, context } = options;
  const idsByPublicId = await resolveRecordIds({
    table: medical_purchase_orders,
    organizationId: context.organizationId,
    publicIds: outputs.map((output) => String(output.id)),
  });
  const items = await repository.findItems([...idsByPublicId.values()]);
  const suppliersById = await suppliersRepository.findSummariesByPublicId(
    outputs.map((output) => (output.supplier as { id: string }).id),
    context.organizationId,
  );
  for (const output of outputs) {
    const id = idsByPublicId.get(String(output.id));
    const own = items.filter((item) => item.medical_purchase_order_id === id);
    output.items = own.map(({ medical_purchase_order_id: _order, ...item }) => ({
      ...item,
      rate: toAmount(item.rate) ?? 0,
      mrp: toAmount(item.mrp),
      amount: toAmount(item.amount) ?? 0,
      taxable_amount: toAmount(item.taxable_amount) ?? 0,
      gst_amount: toAmount(item.gst_amount) ?? 0,
      expiry_month: item.expiry_month?.slice(0, 7) ?? null,
    }));
    output.item_count = own.length;
    output.short_line_count = own.filter((item) => item.is_short === true).length;
    output.free_count = own.reduce((total, item) => total + item.free_quantity, 0);
    const supplier = output.supplier as { id: string };
    const summary = suppliersById.get(supplier.id);
    output.supplier = {
      id: supplier.id,
      name: summary?.name ?? '',
      phone: summary?.phone ?? null,
      gst_number: summary?.gst_number ?? null,
    };
  }
}

/**
 * The medical purchase order rules (launch ROUTE #153, routes-final 11.E, MD15–MD16): the lines
 * and the total, the date, read-only once received, cancel only while ordered, receiving, and
 * what a page reads.
 *
 * @remarks
 * - **Algorithm:** a save resolves its lines (a listed medicine, or a quick one added as typed)
 *   and stores their totals — each line's GST by the invoice calculation (PG4), the order's taxable
 *   and GST totals (PG7); the lines go in after the row. A change or a cancel of a received
 *   order is refused — a change of the note alone excepted (D10). The `receive` action moves each
 *   ticked line into its batch (MD4) as units (× the medicine's units per pack) with the line's
 *   MRP, refreshes
 *   the supplier's price, sets the totals to the received lines', and applies the supplier's open
 *   credits (MD11). Paying is the payments ledger's (MD7). Every read adds the lines, their counts
 *   and the supplier's name. The GST summary and its CSV are collection views (PG9).
 * - **Failure modes:** `ValidationError` on `items`, `order_date`; `ConflictError`
 *   `transition_not_allowed`, `record_already_exists` (a batch number with another expiry),
 *   `batch_full`, `record_changed`.
 */
export function createMedicalPurchaseOrdersRules(
  repository: MedicalPurchaseOrdersRepository,
): BaseRecordRules {
  return {
    prepareCreate: async (values, context) => {
      values.order_date ??= await organizationToday(context);
      await assertOrderDate({ date: values.order_date, context });
      await holdLines({ values, supplierId: values.supplier_id as number, context });
    },
    prepareUpdate: async (values, existing, context) => {
      // D10: a received order still takes its note — and nothing else
      if (Object.keys(values).every((key) => key === 'note')) return;
      assertNotReceived({ existing, action: 'change' });
      await assertOrderDate({ date: values.order_date, context });
      await holdLines({
        values,
        supplierId: (values.supplier_id ?? existing.supplier_id) as number,
        keptLines: values.items === undefined ? [] : await repository.lockItems(existing.id),
        context,
      });
    },
    prepareRemove: (existing) => assertNotReceived({ existing, action: 'cancel' }),
    afterWrite: async (row, change, context) => {
      if (change.kind !== 'create' && change.kind !== 'update') return;
      const lines = pendingLines.get(context);
      pendingLines.delete(context);
      if (!lines) return;
      await repository.replaceItems({
        orderId: row.id,
        organizationId: context.organizationId,
        lines,
      });
    },
    actions: { receive: receiveOrder },
    collectionViews: {
      'gst-summary': (collection) => purchaseGstSummary({ repository, collection }),
      'gst-summary-exports': (collection) => purchaseGstSummaryExport({ repository, collection }),
    },
    decorate: (outputs, context) => decorateOrders({ repository, outputs, context }),
  };
}
