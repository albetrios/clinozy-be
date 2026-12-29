import { findMembershipIdOfUser, resolveRecordIds } from '@/domains/app/base-record.repository.js';
import type { BaseRecordRules, BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import {
  type MedicineBatchRow,
  MedicinesRepository,
} from '@/domains/app/sub-domains/medical/medicines/medicines.repository.js';
import {
  moveMedicineBatch,
  unitPurchaseRate,
} from '@/domains/app/sub-domains/medical/medicines/medicines.stock.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import { paiseOf, roundToPaise, toAmount } from '@/shared/utils/validation/record-fields.util.js';
import { applySupplierCredits, reapplySupplierCredits } from './supplier-credits.ledger.js';
import type { SupplierCreditsRepository } from './supplier-credits.repository.js';
import { supplier_credits } from './supplier-credits.schema.js';

const medicinesRepository = new MedicinesRepository();

/** Moves a credit's packs in or out of its batch (MD4) — named by its medicine for the 409. */
async function moveCreditPacks(options: {
  context: BaseRecordWriteContext;
  batchId: number;
  change: number;
}): Promise<void> {
  const batch = await medicinesRepository.findBatch(options.batchId);
  const medicine =
    batch === null
      ? null
      : (await medicinesRepository.findLive([batch.medicine_id])).get(batch.medicine_id);
  await moveMedicineBatch({
    context: options.context,
    batchId: options.batchId,
    change: options.change,
    ...(medicine ? { name: String(medicine.name) } : {}),
  });
}

/**
 * MS8 (fix-medicine-stock-returns): what one pack of a returned batch is credited at — the batch's
 * purchase rate, else the chosen supplier's price, else the price sent with the return, as one unit's
 * rate. A price that leaves a unit at 0 counts as none; without any it is a 400 `pack_rate`, so a
 * return is never credited at 0 in silence.
 */
async function returnedUnitRate(options: {
  batch: MedicineBatchRow | null;
  supplierId: number;
  sent: number | undefined;
  unitsPerPack: number;
}): Promise<number> {
  const { batch, supplierId, unitsPerPack } = options;
  const unitRate = (packRate: unknown) =>
    unitPurchaseRate({ packRate: toAmount(packRate) ?? 0, unitsPerPack });
  const own = unitRate(batch?.purchase_rate);
  if (own > 0) return own;
  const supplierRate = batch
    ? unitRate(
        await medicinesRepository.findSupplierRate({ medicineId: batch.medicine_id, supplierId }),
      )
    : 0;
  const rate = supplierRate || unitRate(options.sent);
  if (rate > 0) return rate;
  throw fieldValidationError({
    field: 'pack_rate',
    messageKey: 'errors:validation.supplierCreditPackRateRequired',
  });
}

/**
 * The supplier credit rules (launch ROUTE #153, routes-final 11.C, MD11; rev 2 MD32, MD34): "Return
 * expiring stock" takes the packs out of the batch at what a pack cost, and the credit is applied
 * to the supplier's dues at once; a void puts the packs back and takes the credit off the dues, its
 * undo takes the packs again and applies it again.
 *
 * @remarks
 * - **Algorithm:** a create prices the batch ({@link returnedUnitRate}, MS8), takes the quantity out
 *   of it (guarded, MD4), works out the credit (`amount` = quantity × rate, the rate a unit's — the
 *   pack rate over the medicine's units per pack, which the credit keeps, MS12) and names the
 *   caller's membership (K2); a credit that is not the amount the form showed is refused (MS9); once written, the
 *   supplier's open credits are applied to their received orders still due, oldest first. A void
 *   puts the quantity back into the batch; an undo takes it again; after either, the supplier's
 *   live credits are applied again oldest first ({@link reapplySupplierCredits}). Every read adds
 *   the supplier, medicine and batch names.
 * - **Failure modes:** `ValidationError` on `pack_rate`; `ConflictError` `not_enough_stock` (more
 *   than the batch holds — on create or undo), `batch_full` (a void past 9999 packs),
 *   `record_changed` (a balance moved meanwhile, or the credit is not `expected_amount`).
 */
export function createSupplierCreditsRules(repository: SupplierCreditsRepository): BaseRecordRules {
  return {
    prepareCreate: async (values, context) => {
      const batch = await medicinesRepository.findBatch(values.medicine_batch_id as number);
      const medicine = batch ? await medicinesRepository.findById(batch.medicine_id) : null;
      const quantity = values.quantity as number;
      const unitsPerPack = Number(medicine?.units_per_pack ?? 1);
      const { pack_rate: sentRate, expected_amount: expectedAmount } = values;
      delete values.pack_rate;
      delete values.expected_amount;
      const rate = await returnedUnitRate({
        batch,
        supplierId: values.supplier_id as number,
        sent: sentRate as number | undefined,
        unitsPerPack,
      });
      const amount = roundToPaise(quantity * rate);
      if (expectedAmount !== undefined && paiseOf(expectedAmount) !== paiseOf(amount)) {
        throw new ConflictError('errors:supplierCreditAmountChanged').withReason('record_changed');
      }
      values.medicine_id = batch?.medicine_id;
      values.units_per_pack = unitsPerPack;
      values.rate = rate.toFixed(2);
      values.amount = amount.toFixed(2);
      values.created_by_membership_id = await findMembershipIdOfUser({
        organizationId: context.organizationId,
        userId: context.userId,
      });
      await moveCreditPacks({
        context,
        batchId: values.medicine_batch_id as number,
        change: -quantity,
      });
    },
    prepareRemove: async (existing, context) => {
      await moveCreditPacks({
        context,
        batchId: existing.medicine_batch_id as number,
        change: existing.quantity as number,
      });
    },
    prepareRestore: async (deleted, context) => {
      await moveCreditPacks({
        context,
        batchId: deleted.medicine_batch_id as number,
        change: -(deleted.quantity as number),
      });
    },
    afterWrite: async (row, change, context) => {
      const supplierId = row.supplier_id as number;
      if (change.kind === 'create') await applySupplierCredits({ context, supplierId });
      if (change.kind === 'delete' || change.kind === 'restore') {
        await reapplySupplierCredits({ context, supplierId });
      }
    },
    decorate: async (outputs, context) => {
      const idsByPublicId = await resolveRecordIds({
        table: supplier_credits,
        organizationId: context.organizationId,
        publicIds: outputs.map((output) => String(output.id)),
      });
      const names = await repository.findNames([...idsByPublicId.values()]);
      for (const output of outputs) {
        const id = idsByPublicId.get(String(output.id));
        const row = id === undefined ? undefined : names.get(id);
        if (!row) continue;
        output.supplier_name = row.supplier_name;
        output.medicine_name = row.medicine_name;
        output.batch_number = row.batch_number;
        output.units_per_pack = row.units_per_pack;
      }
    },
  };
}
