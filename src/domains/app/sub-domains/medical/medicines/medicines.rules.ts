import { type BaseRecordRow, resolveRecordIds } from '@/domains/app/base-record.repository.js';
import type {
  BaseRecordCollectionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { manufacturers } from '@/domains/app/sub-domains/medical/manufacturers/manufacturers.schema.js';
import { suppliers } from '@/domains/app/sub-domains/medical/suppliers/suppliers.schema.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import { isPostgresUniqueViolation } from '@/shared/utils/infrastructure/postgres-error.util.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import { roundToPaise, toAmount } from '@/shared/utils/validation/record-fields.util.js';
import { MEDICINE_DEFAULT_MAX_STOCK, MEDICINE_DEFAULT_MIN_STOCK } from './medicines.constants.js';
import {
  type MedicineBatchInput,
  type MedicineSupplierPriceInput,
  NearExpiryDiscountDto,
} from './medicines.dto.js';
import type { MedicineBatchValues, MedicinesRepository } from './medicines.repository.js';
import { medicines } from './medicines.schema.js';
import { medicineStockLevel } from './medicines.serializer.js';
import { moveMedicineBatch } from './medicines.stock.js';

/** What a save writes after the medicine row: its batches and prices, when sent (MD13). */
interface PendingMedicine {
  batches: MedicineBatchInput[] | undefined;
  prices: MedicineSupplierPriceInput[] | undefined;
  supplierIds: Map<string, number>;
}

/** The saves in flight, by their write context — set by `prepare*`, read by `afterWrite`. */
const pendingMedicines = new WeakMap<BaseRecordWriteContext, PendingMedicine>();

/** `2027-03` → `2027-03-01` (the month's first day, as stored). */
function monthStartOf(month: string): string {
  return `${month}-01`;
}

/** MD12: a medicine that is not quick has an MRP above 0 and a manufacturer; stock levels in order. */
function assertMedicineComplete(values: Readonly<Record<string, unknown>>): void {
  if (values.is_quick !== true) {
    if ((toAmount(values.mrp) ?? 0) <= 0) {
      throw fieldValidationError({
        field: 'mrp',
        messageKey: 'errors:validation.medicineMrpRequired',
      });
    }
    if (typeof values.manufacturer_id !== 'number') {
      throw fieldValidationError({
        field: 'manufacturer_id',
        messageKey: 'errors:validation.medicineManufacturerRequired',
      });
    }
  }
  const minStock = Number(values.min_stock ?? MEDICINE_DEFAULT_MIN_STOCK);
  const maxStock = Number(values.max_stock ?? MEDICINE_DEFAULT_MAX_STOCK);
  if (maxStock < minStock) {
    throw fieldValidationError({
      field: 'max_stock',
      messageKey: 'errors:validation.medicineMaxBelowMin',
    });
  }
}

/**
 * D7 (change-pharmacy-record-fields): units per pack changes only while the medicine holds no
 * stock — its batches count units, which would change meaning — a 409 `medicine_has_stock`.
 */
function assertUnitsPerPackChangeable({
  values,
  existing,
}: {
  values: Readonly<Record<string, unknown>>;
  existing: BaseRecordRow;
}): void {
  if (values.units_per_pack === undefined) return;
  if (Number(values.units_per_pack) === Number(existing.units_per_pack)) return;
  if (Number(existing.quantity) > 0) {
    throw new ConflictError('errors:medicineUnitsPerPackHasStock', {
      name: String(existing.name),
    }).withReason('medicine_has_stock');
  }
}

/** MD13: the suppliers a save's batches and prices name — live here, else a 400 on that list. */
async function resolveSaveSuppliers(options: {
  batches: readonly MedicineBatchInput[] | undefined;
  prices: readonly MedicineSupplierPriceInput[] | undefined;
  context: BaseRecordWriteContext;
}): Promise<Map<string, number>> {
  const named = [
    ...(options.batches ?? []).flatMap((batch) => (batch.supplier_id ? [batch.supplier_id] : [])),
    ...(options.prices ?? []).map((price) => price.supplier_id),
  ];
  const ids = await resolveRecordIds({
    table: suppliers,
    organizationId: options.context.organizationId,
    publicIds: named,
  });
  for (const [field, list] of [
    [
      'batches',
      (options.batches ?? []).flatMap((batch) => (batch.supplier_id ? [batch.supplier_id] : [])),
    ],
    ['supplier_prices', (options.prices ?? []).map((price) => price.supplier_id)],
  ] as const) {
    const unknown = list.find((publicId) => !ids.has(publicId));
    if (unknown !== undefined) {
      throw fieldValidationError({
        field,
        messageKey: 'errors:validation.recordReferenceNotFound',
        messageParams: { id: unknown, label: 'supplier' },
      });
    }
  }
  return ids;
}

/**
 * MD13: a save's batches, a kept one without the supplier it already has — who a batch was bought
 * from is checked when it changes, so one deleted since never blocks a new count.
 */
async function withoutKeptSuppliers(options: {
  repository: MedicinesRepository;
  medicineId: number;
  batches: readonly MedicineBatchInput[];
}): Promise<MedicineBatchInput[]> {
  const bought = await options.repository.findBatchSuppliers(options.medicineId);
  return options.batches.map((batch) => {
    if (!(batch.id && batch.supplier_id) || bought.get(batch.id) !== batch.supplier_id) {
      return batch;
    }
    const { supplier_id: _kept, ...rest } = batch;
    return rest;
  });
}

/** Takes the batches and prices out of a save's values and keeps them for `afterWrite`. */
async function holdBatchesAndPrices({
  repository,
  medicineId,
  values,
  context,
}: {
  repository: MedicinesRepository;
  /** The medicine changed; none on a create. */
  medicineId?: number;
  values: Record<string, unknown>;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const sent = values.batches as MedicineBatchInput[] | undefined;
  const batches =
    sent && medicineId !== undefined
      ? await withoutKeptSuppliers({ repository, medicineId, batches: sent })
      : sent;
  const prices = values.supplier_prices as MedicineSupplierPriceInput[] | undefined;
  delete values.batches;
  delete values.supplier_prices;
  pendingMedicines.set(context, {
    batches,
    prices,
    supplierIds: await resolveSaveSuppliers({ batches, prices, context }),
  });
}

/** MD13: every kept batch (`id`) is one of this medicine's — 400 on `batches` otherwise. */
function assertBatchesOfMedicine({
  batches,
  byPublicId,
}: {
  batches: readonly MedicineBatchInput[];
  byPublicId: ReadonlyMap<string, unknown>;
}): void {
  for (const batch of batches) {
    if (batch.id !== undefined && !byPublicId.has(batch.id)) {
      throw fieldValidationError({
        field: 'batches',
        messageKey: 'errors:validation.medicineBatchNotOfMedicine',
        messageParams: { id: batch.id },
      });
    }
  }
}

/** The medicine has a batch of that number — a 409 `record_already_exists`. */
function batchNumberTaken(batchNumber: string): ConflictError {
  return new ConflictError('errors:medicineBatchNumberTaken', {
    batch_number: batchNumber,
  }).withReason('record_already_exists');
}

/** MD13: a batch number a left-out batch keeps is not free — 409 `record_already_exists`. */
function assertBatchNumbersFree({
  batches,
  leftOut,
}: {
  batches: readonly MedicineBatchInput[];
  leftOut: readonly { batch_number: string }[];
}): void {
  const taken = new Set(leftOut.map((batch) => batch.batch_number.toLowerCase()));
  for (const batch of batches) {
    if (taken.has(batch.batch_number.toLowerCase())) {
      throw batchNumberTaken(batch.batch_number);
    }
  }
}

/** A batch's stored details — the rate and the supplier only when the save sent them. */
function batchDetails({
  batch,
  supplierIds,
}: {
  batch: MedicineBatchInput;
  supplierIds: ReadonlyMap<string, number>;
}): Omit<MedicineBatchValues, 'quantity'> & { batch_number: string; expiry_month: string } {
  const details: Omit<MedicineBatchValues, 'quantity'> & {
    batch_number: string;
    expiry_month: string;
  } = {
    batch_number: batch.batch_number,
    expiry_month: monthStartOf(batch.expiry_month),
  };
  if (batch.purchase_rate !== undefined) {
    details.purchase_rate = batch.purchase_rate === null ? null : batch.purchase_rate.toFixed(2);
  }
  if (batch.mrp !== undefined) {
    details.mrp = batch.mrp === null ? null : batch.mrp.toFixed(2);
  }
  if (batch.supplier_id !== undefined) {
    details.supplier_id =
      batch.supplier_id === null ? null : (supplierIds.get(batch.supplier_id) ?? null);
  }
  return details;
}

/**
 * Gives kept batches their new numbers before anything else takes one: each steps aside to a
 * number of its own first, so two batches can swap theirs. One a delivery added at this moment has
 * is a 409 `record_already_exists`.
 */
async function renumberBatches(options: {
  repository: MedicinesRepository;
  kept: readonly { batch: MedicineBatchInput; row: { id: number; batch_number: string } }[];
  userId: number | null;
}): Promise<void> {
  const { repository, userId } = options;
  const renamed = options.kept.filter(
    ({ batch, row }) => batch.batch_number.toLowerCase() !== row.batch_number.toLowerCase(),
  );
  for (const { row } of renamed) {
    // A number is trimmed when it is typed, so none ever starts with a space
    await repository.updateBatch({ id: row.id, values: { batch_number: ` ${row.id}` }, userId });
  }
  for (const { batch, row } of renamed) {
    const values = { batch_number: batch.batch_number };
    try {
      await repository.updateBatch({ id: row.id, values, userId });
    } catch (error) {
      if (isPostgresUniqueViolation(error)) throw batchNumberTaken(batch.batch_number);
      throw error;
    }
  }
}

/**
 * MD13: a save's batch list — a kept batch (its `id`) changes its details and its quantity moves
 * by the difference; a new one is added; a stored one left out goes to zero (and stays). A number
 * the medicine already holds (a left-out batch keeps its own) is a 409 `record_already_exists`.
 */
async function syncBatches(options: {
  repository: MedicinesRepository;
  medicine: BaseRecordRow;
  batches: readonly MedicineBatchInput[];
  supplierIds: ReadonlyMap<string, number>;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, medicine, context } = options;
  const name = String(medicine.name);
  const stored = await repository.lockBatches(medicine.id);
  const byPublicId = new Map(stored.map((batch) => [batch.public_id, batch]));
  assertBatchesOfMedicine({ batches: options.batches, byPublicId });
  const keptIds = new Set(options.batches.flatMap((batch) => (batch.id ? [batch.id] : [])));
  const leftOut = stored.filter((batch) => !keptIds.has(batch.public_id));
  assertBatchNumbersFree({ batches: options.batches, leftOut });
  for (const batch of leftOut) {
    await moveMedicineBatch({ context, batchId: batch.id, change: -batch.quantity, name });
  }
  const kept = options.batches.flatMap((batch) => {
    const row = batch.id === undefined ? undefined : byPublicId.get(batch.id);
    return row ? [{ batch, row }] : [];
  });
  await renumberBatches({ repository, kept, userId: context.userId });
  for (const { batch, row } of kept) {
    await repository.updateBatch({
      id: row.id,
      values: batchDetails({ batch, supplierIds: options.supplierIds }),
      userId: context.userId,
    });
    await moveMedicineBatch({
      context,
      batchId: row.id,
      change: batch.quantity - row.quantity,
      name,
    });
  }
  for (const batch of options.batches.filter((candidate) => candidate.id === undefined)) {
    const details = batchDetails({ batch, supplierIds: options.supplierIds });
    const added = await repository.insertBatch({
      ...details,
      medicine_id: medicine.id,
      organization_id: context.organizationId,
      created_by_user_id: context.userId,
    });
    if (!added) throw batchNumberTaken(batch.batch_number);
    await moveMedicineBatch({ context, batchId: added.id, change: batch.quantity, name });
  }
}

/** After a save's row: its batches and prices, when the save sent them (MD13). */
async function writeBatchesAndPrices(options: {
  repository: MedicinesRepository;
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, row, context } = options;
  const pending = pendingMedicines.get(context);
  pendingMedicines.delete(context);
  if (!pending) return;
  if (pending.batches) {
    await syncBatches({
      repository,
      medicine: row,
      batches: pending.batches,
      supplierIds: pending.supplierIds,
      context,
    });
  }
  if (pending.prices) {
    await repository.replacePrices({
      medicineId: row.id,
      organizationId: context.organizationId,
      prices: pending.prices.map((price) => ({
        supplier_id: pending.supplierIds.get(price.supplier_id)!,
        rate: price.rate.toFixed(2),
        free_quantity: price.free_quantity ?? 0,
        lead_days: price.lead_days ?? 0,
      })),
    });
  }
}

/** MD12: the batches, prices, nearest expiry, best rate, margin and manufacturer of a page. */
async function decorateMedicines(options: {
  repository: MedicinesRepository;
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, outputs, context } = options;
  const idsByPublicId = await resolveRecordIds({
    table: medicines,
    organizationId: context.organizationId,
    publicIds: outputs.map((output) => String(output.id)),
  });
  const ids = [...idsByPublicId.values()];
  const batches = await repository.findStockedBatches({
    medicineIds: ids,
    organizationId: context.organizationId,
  });
  const prices = await repository.findPrices(ids);
  const manufacturerPublicIds = outputs.flatMap((output) => {
    const manufacturer = output.manufacturer as { id: string } | null;
    return manufacturer ? [manufacturer.id] : [];
  });
  const manufacturerIds = await resolveRecordIds({
    table: manufacturers,
    organizationId: context.organizationId,
    publicIds: manufacturerPublicIds,
  });
  const manufacturerRows = await repository.findManufacturers([...manufacturerIds.values()]);
  for (const output of outputs) {
    const id = idsByPublicId.get(String(output.id));
    const ownBatches = batches.filter((batch) => batch.medicine_id === id);
    const ownPrices = prices.filter((price) => price.medicine_id === id);
    output.batches = ownBatches.map(({ medicine_id: _medicine, ...batch }) => ({
      ...batch,
      expiry_month: batch.expiry_month.slice(0, 7),
      purchase_rate: toAmount(batch.purchase_rate),
      mrp: toAmount(batch.mrp),
    }));
    const sellable = ownBatches.filter((batch) => !batch.is_expired);
    // What can be sold decides the level (MD5): expired packs stay in `quantity` until written off.
    output.stock_level = medicineStockLevel({
      quantity: sellable.reduce((total, batch) => total + batch.quantity, 0),
      min_stock: Number(output.min_stock),
    });
    const nearest = sellable[0];
    output.nearest_expiry = nearest
      ? { expiry_month: nearest.expiry_month.slice(0, 7), batch_number: nearest.batch_number }
      : null;
    output.supplier_prices = ownPrices.map(({ medicine_id: _medicine, rate, ...price }) => ({
      ...price,
      rate: toAmount(rate) ?? 0,
    }));
    const best = ownPrices[0];
    const mrp = Number(output.mrp);
    output.best_rate = best
      ? {
          rate: toAmount(best.rate) ?? 0,
          supplier_id: best.supplier_id,
          supplier_name: best.supplier_name,
        }
      : null;
    output.margin_percent =
      best && mrp > 0 ? roundToPaise(((mrp - (toAmount(best.rate) ?? 0)) / mrp) * 100) : null;
    const manufacturer = output.manufacturer as { id: string } | null;
    const manufacturerId = manufacturer ? manufacturerIds.get(manufacturer.id) : undefined;
    // One deleted since is none (a medicine undone after its maker went), never a nameless one.
    output.manufacturer =
      manufacturerId === undefined ? null : (manufacturerRows.get(manufacturerId) ?? null);
  }
}

/** MD14: "Sell all at 20% off" / "Remove near-expiry discount" — how many changed. */
async function setNearExpiryDiscount(input: BaseRecordCollectionInput): Promise<unknown> {
  const body = parseWithSchema({ schema: NearExpiryDiscountDto, data: input.input });
  const updated = await (input.repository as MedicinesRepository).setNearExpiryDiscount({
    organizationId: input.context.organizationId,
    withinDays: body.expiring_within_days,
    percent: body.discount_percent,
    userId: input.context.userId,
  });
  return { updated_count: updated };
}

/**
 * The medicine rules (launch ROUTE #153, routes-final 11.D, MD12–MD14): the quick rules, the stock
 * levels, the batches and prices with the stock kept in step, delete only at zero, what a page
 * reads, and the near-expiry discount.
 *
 * @remarks
 * - **Algorithm:** a medicine that is not quick needs an MRP above 0 and a manufacturer; "Fill up
 *   to" is never under "Reorder at"; units per pack changes only while it holds no stock. A quick one loses its flag once its MRP and composition are
 *   set. The batches are the whole list on a save — kept ones move by the difference, new ones
 *   arrive, left-out ones go to zero (MD13), each through the guarded batch move (MD4); the prices
 *   are replaced. Every read adds the stocked batches (earliest expiry first), the prices (lowest
 *   first), the nearest expiry, the best rate and the margin, and the manufacturer's name and tone.
 * - **Failure modes:** `ValidationError` on `mrp`, `manufacturer_id`, `max_stock`, `batches`,
 *   `supplier_prices`; `ConflictError` `record_already_exists` (a batch number),
 *   `not_enough_stock`, `batch_full`, `medicine_has_stock` (a delete, or a units-per-pack change,
 *   with stock).
 */
export function createMedicinesRules(repository: MedicinesRepository): BaseRecordRules {
  return {
    prepareCreate: async (values, context) => {
      values.is_quick ??= false;
      if (values.is_quick === true) values.mrp ??= 0;
      assertMedicineComplete(values);
      await holdBatchesAndPrices({ repository, values, context });
    },
    prepareUpdate: async (values, existing, context) => {
      const merged = { ...existing, ...values };
      assertMedicineComplete(merged);
      assertUnitsPerPackChangeable({ values, existing });
      if (
        existing.is_quick === true &&
        (toAmount(merged.mrp) ?? 0) > 0 &&
        typeof merged.composition === 'string'
      ) {
        values.is_quick = false;
      }
      await holdBatchesAndPrices({ repository, medicineId: existing.id, values, context });
    },
    prepareRemove: (existing) => {
      if (Number(existing.quantity) > 0) {
        throw new ConflictError('errors:medicineHasStock').withReason('medicine_has_stock');
      }
    },
    afterWrite: async (row, change, context) => {
      if (change.kind !== 'create' && change.kind !== 'update') return;
      await writeBatchesAndPrices({ repository, row, context });
    },
    decorate: (outputs, context) => decorateMedicines({ repository, outputs, context }),
    collectionActions: { 'near-expiry-discount': setNearExpiryDiscount },
  };
}
