import { and, asc, eq, gt, gte, inArray, isNull, not, or, sql, type SQL } from 'drizzle-orm';
import {
  getRequestDatabase,
  setLocalDatabaseConfig,
} from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  acquireResourceQuotaLock,
  RESOURCE_QUOTA_LOCK_NAMESPACE,
} from '@/infrastructure/database/resource-quota-lock.util.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  BaseRecordRepository,
  type BaseRecordRow,
  nullsLastSortKeys,
  organizationTodaySql,
} from '@/domains/app/base-record.repository.js';
import { manufacturers } from '@/domains/app/sub-domains/medical/manufacturers/manufacturers.schema.js';
import { suppliers } from '@/domains/app/sub-domains/medical/suppliers/suppliers.schema.js';
import { databaseUpdatedAtTimestamp } from '@/shared/utils/infrastructure/database-timestamp.util.js';
import {
  MEDICINE_NEAR_EXPIRY_DAYS,
  MEDICINE_QUANTITY_MAX,
  MEDICINE_STOCK_LEVEL,
} from './medicines.constants.js';
import { medicine_batches, medicine_supplier_prices, medicines } from './medicines.schema.js';

/** The first day of the organization's current month — a batch from an earlier month is expired (MD5). */
function thisMonthSql(organizationId: number): SQL {
  return sql`date_trunc('month', ${organizationTodaySql(organizationId)})::date`;
}

/** MD12: a medicine's nearest expiry — its earliest unexpired batch with stock (null when none). */
function nearestExpirySql(organizationId: number): SQL {
  return sql`(select min(${medicine_batches.expiry_month}) from ${medicine_batches} where ${medicine_batches.medicine_id} = ${medicines.id} and ${medicine_batches.quantity} > 0 and ${medicine_batches.expiry_month} >= ${thisMonthSql(organizationId)})`;
}

/** MD27: the medicine's live manufacturer's name (one without, or whose was deleted, has none). */
const MANUFACTURER_NAME = sql`(select ${manufacturers.name} from ${manufacturers} where ${manufacturers.id} = ${medicines.manufacturer_id} and ${manufacturers.deleted_at} is null)`;

/** MD12: the lowest price of a live supplier — the row's `best_rate`. */
const BEST_RATE = sql`(select min(${medicine_supplier_prices.rate}) from ${medicine_supplier_prices} join ${suppliers} on ${suppliers.id} = ${medicine_supplier_prices.supplier_id} where ${medicine_supplier_prices.medicine_id} = ${medicines.id} and ${suppliers.deleted_at} is null)`;

/** MD12, MD27: (MRP − best rate) ÷ MRP, in percent to the paisa — the row's `margin_percent`. */
const MARGIN_PERCENT = sql`(case when ${medicines.mrp} > 0 then round((${medicines.mrp} - ${BEST_RATE}) / ${medicines.mrp} * 100, 2) end)`;

/** MD14: a batch whose month ends within `days` of today (and has not ended). */
function batchExpiresWithinSql(organizationId: number, days: number): SQL<boolean> {
  return sql<boolean>`(${medicine_batches.expiry_month} >= ${thisMonthSql(organizationId)} and (${medicine_batches.expiry_month} + interval '1 month' - interval '1 day')::date <= ${organizationTodaySql(organizationId)} + ${days}::int)`;
}

/** MD12, MD14: a batch with stock that {@link batchExpiresWithinSql expires within} `days`. */
function expiringWithinSql(organizationId: number, days: number): SQL {
  return sql`exists (select 1 from ${medicine_batches} where ${medicine_batches.medicine_id} = ${medicines.id} and ${medicine_batches.quantity} > 0 and ${batchExpiresWithinSql(organizationId, days)})`;
}

/** MD5: what can be sold — the unexpired batches' sum (`quantity` counts the expired ones too). */
function sellableQuantitySql(organizationId: number): SQL {
  return sql`(select coalesce(sum(${medicine_batches.quantity}), 0) from ${medicine_batches} where ${medicine_batches.medicine_id} = ${medicines.id} and ${medicine_batches.quantity} > 0 and ${medicine_batches.expiry_month} >= ${thisMonthSql(organizationId)})`;
}

/** MD12: each stock level as a condition on what can be sold — out at 0, low up to "Reorder at", else ok. */
function stockLevelSql(level: string, organizationId: number): SQL {
  const sellable = sellableQuantitySql(organizationId);
  if (level === MEDICINE_STOCK_LEVEL.OUT) return sql`${sellable} = 0`;
  if (level === MEDICINE_STOCK_LEVEL.LOW) {
    return sql`(${sellable} > 0 and ${sellable} <= ${medicines.min_stock})`;
  }
  return sql`${sellable} > ${medicines.min_stock}`;
}

/** A batch as a write reads it. */
export interface MedicineBatchRow {
  id: number;
  public_id: string;
  medicine_id: number;
  batch_number: string;
  expiry_month: string;
  quantity: number;
  purchase_rate: string | null;
  mrp: string | null;
  supplier_id: number | null;
}

/** A batch a sale may draw from (MD5) — `is_near_expiry`: its packs take the discount (MD14). */
export interface MedicineSellableBatchRow extends MedicineBatchRow {
  is_near_expiry: boolean;
}

/** A batch as a page reads it — public ids (11.D.6). */
export interface MedicineBatchReadRow {
  medicine_id: number;
  id: string;
  batch_number: string;
  expiry_month: string;
  quantity: number;
  purchase_rate: string | null;
  mrp: string | null;
  supplier_id: string | null;
  is_expired: boolean;
}

/** A supplier's price as a page reads it (11.D.6). */
export interface MedicineSupplierPriceReadRow {
  medicine_id: number;
  supplier_id: string;
  supplier_name: string;
  rate: string;
  free_quantity: number;
  lead_days: number;
}

/** A batch's columns as a write sets them. */
export type MedicineBatchValues = Partial<{
  batch_number: string;
  expiry_month: string;
  quantity: number;
  purchase_rate: string | null;
  mrp: string | null;
  supplier_id: number | null;
  medical_purchase_order_id: number | null;
}>;

/** The columns a batch read selects. */
const BATCH_COLUMNS = {
  id: medicine_batches.id,
  public_id: medicine_batches.public_id,
  medicine_id: medicine_batches.medicine_id,
  batch_number: medicine_batches.batch_number,
  expiry_month: medicine_batches.expiry_month,
  quantity: medicine_batches.quantity,
  purchase_rate: medicine_batches.purchase_rate,
  mrp: medicine_batches.mrp,
  supplier_id: medicine_batches.supplier_id,
};

/**
 * Persistence for `app.medicines` with its batches (`app.medicine_batches`) and supplier prices
 * (`app.medicine_supplier_prices`) — launch ROUTE #153, routes-final 11.D.
 *
 * @remarks
 * - **Algorithm:** `q` on the name and composition, or the number (`#458`); sorts `name` (A–Z,
 *   the default), `medicine_number`, `quantity`, `sellable_quantity` (the unexpired batches', as the
 *   stock level counts), `mrp`, `nearest_expiry` (none last),
 *   `manufacturer_name` (A–Z, none last) and `margin_percent` (highest first, none last — MD27) and
 *   `created_at`; derived filters `manufacturer_ids`, `stock_level`, `expiring_within_days` and
 *   `supplier_id` (a price from them). Stock moves in one guarded statement per batch and its
 *   medicine, never below 0 (MD4); a sale reads the unexpired batches locked, earliest expiry
 *   first (MD5).
 */
export class MedicinesRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: medicines,
      entity: 'medicine',
      searchColumns: ['name', 'composition'],
      numberColumn: 'medicine_number',
      sortColumns: { created_at: 'created_at', name: 'text' },
      sortKeys: {
        medicine_number: { keys: [{ value: 'medicine_number' }], defaultOrder: 'desc' },
        quantity: { keys: [{ value: 'quantity' }], defaultOrder: 'asc' },
        sellable_quantity: {
          keys: [
            { value: (organizationId) => sellableQuantitySql(organizationId), sqlType: 'numeric' },
          ],
          defaultOrder: 'asc',
        },
        mrp: { keys: [{ value: 'mrp' }], defaultOrder: 'desc' },
        nearest_expiry: {
          keys: nullsLastSortKeys({
            value: (organizationId) => nearestExpirySql(organizationId),
            sqlType: 'date',
            empty: sql`'2000-01-01'::date`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
        manufacturer_name: {
          keys: nullsLastSortKeys({
            value: () => MANUFACTURER_NAME,
            sqlType: 'text',
            empty: sql`''`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
        margin_percent: {
          keys: nullsLastSortKeys({
            value: () => MARGIN_PERCENT,
            sqlType: 'numeric',
            empty: sql`0::numeric`,
            defaultOrder: 'desc',
          }),
          defaultOrder: 'desc',
        },
      },
      derivedFilters: {
        manufacturer_ids: (value) =>
          sql`${medicines.manufacturer_id} in (select ${manufacturers.id} from ${manufacturers} where ${inArray(manufacturers.public_id, value as string[])})`,
        stock_level: (value, organizationId) =>
          sql`(${sql.join(
            (value as string[]).map((level) => stockLevelSql(level, organizationId)),
            sql` or `,
          )})`,
        expiring_within_days: (value, organizationId) =>
          expiringWithinSql(organizationId, Number(value)),
        supplier_id: (value) =>
          sql`exists (select 1 from ${medicine_supplier_prices} join ${suppliers} on ${suppliers.id} = ${medicine_supplier_prices.supplier_id} where ${medicine_supplier_prices.medicine_id} = ${medicines.id} and ${suppliers.public_id} = ${String(value)})`,
      },
      defaultSort: 'name',
      defaultOrder: 'asc',
    });
  }

  /** A medicine's batches, locked for a write, oldest first. */
  async lockBatches(medicineId: number): Promise<MedicineBatchRow[]> {
    return getRequestDatabase()
      .select(BATCH_COLUMNS)
      .from(medicine_batches)
      .where(eq(medicine_batches.medicine_id, medicineId))
      .orderBy(asc(medicine_batches.id))
      .for('update');
  }

  /** Who each of a medicine's batches was bought from, deleted suppliers too: batch id → supplier id. */
  async findBatchSuppliers(medicineId: number): Promise<Map<string, string>> {
    const rows = await getRequestDatabase()
      .select({ batch_id: medicine_batches.public_id, supplier_id: suppliers.public_id })
      .from(medicine_batches)
      .innerJoin(suppliers, eq(suppliers.id, medicine_batches.supplier_id))
      .where(eq(medicine_batches.medicine_id, medicineId));
    return new Map(rows.map((row) => [row.batch_id, row.supplier_id]));
  }

  /**
   * MS23 (fix-medicine-stock-returns): makes a receipt of goods wait for another of the same
   * medicines — every batch, then every medicine, in one order (a sale too takes a batch first).
   * The turn comes first of all: a receipt that waited for the medicine alone would not hold the
   * batch the one before it made, and the next one would.
   */
  async lockForReceipt(medicineIds: number[]): Promise<void> {
    if (medicineIds.length === 0) return;
    for (const key of [...new Set(medicineIds)].sort((first, second) => first - second)) {
      await acquireResourceQuotaLock({
        namespace: RESOURCE_QUOTA_LOCK_NAMESPACE.MEDICINE_RECEIPT,
        key,
      });
    }
    const database = getRequestDatabase();
    await database
      .select({ id: medicine_batches.id })
      .from(medicine_batches)
      .where(inArray(medicine_batches.medicine_id, medicineIds))
      .orderBy(asc(medicine_batches.medicine_id), asc(medicine_batches.id))
      .for('update');
    await database
      .select({ id: medicines.id })
      .from(medicines)
      .where(inArray(medicines.id, medicineIds))
      .orderBy(asc(medicines.id))
      .for('update');
  }

  /** One batch (any medicine of the organization), or null. */
  async findBatch(batchId: number): Promise<MedicineBatchRow | null> {
    const rows = await getRequestDatabase()
      .select(BATCH_COLUMNS)
      .from(medicine_batches)
      .where(eq(medicine_batches.id, batchId))
      .limit(1);
    return rows[0] ?? null;
  }

  /** A medicine's batch by its number, in any case (MD5), or null. */
  async findBatchByNumber(options: {
    medicineId: number;
    batchNumber: string;
  }): Promise<MedicineBatchRow | null> {
    const rows = await getRequestDatabase()
      .select(BATCH_COLUMNS)
      .from(medicine_batches)
      .where(
        and(
          eq(medicine_batches.medicine_id, options.medicineId),
          sql`lower(${medicine_batches.batch_number}) = lower(${options.batchNumber})`,
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * MD5: a medicine's batches a sale may draw from — stock left, its month not before
   * `monthStart` — earliest expiry first, then the oldest; locked for the write.
   */
  async lockSellableBatches(options: {
    medicineId: number;
    organizationId: number;
    monthStart: string;
  }): Promise<MedicineSellableBatchRow[]> {
    return getRequestDatabase()
      .select({
        ...BATCH_COLUMNS,
        is_near_expiry: batchExpiresWithinSql(options.organizationId, MEDICINE_NEAR_EXPIRY_DAYS),
      })
      .from(medicine_batches)
      .where(
        and(
          eq(medicine_batches.medicine_id, options.medicineId),
          gt(medicine_batches.quantity, 0),
          gte(medicine_batches.expiry_month, options.monthStart),
        ),
      )
      .orderBy(asc(medicine_batches.expiry_month), asc(medicine_batches.id))
      .for('update');
  }

  /**
   * Adds a batch at 0 — its stock arrives through {@link moveBatchStock} (MD4). Null when the
   * medicine has a batch of that number already, one another save adds at this moment included.
   */
  async insertBatch(
    values: MedicineBatchValues & {
      medicine_id: number;
      organization_id: number;
      batch_number: string;
      expiry_month: string;
      created_by_user_id: number | null;
    },
  ): Promise<MedicineBatchRow | null> {
    const rows = await getRequestDatabase()
      .insert(medicine_batches)
      .values({
        ...values,
        quantity: 0,
        updated_by_user_id: values.created_by_user_id,
        public_id: generatePublicId('medicineBatch'),
      } as never)
      .onConflictDoNothing()
      .returning(BATCH_COLUMNS);
    return rows[0] ?? null;
  }

  /** Changes a batch's details (never its quantity — {@link moveBatchStock}). */
  async updateBatch(options: {
    id: number;
    values: Omit<MedicineBatchValues, 'quantity'>;
    userId: number | null;
  }): Promise<void> {
    if (Object.keys(options.values).length === 0) return;
    await getRequestDatabase()
      .update(medicine_batches)
      .set({
        ...options.values,
        updated_at: databaseUpdatedAtTimestamp(medicine_batches.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(eq(medicine_batches.id, options.id));
  }

  /**
   * MD4: moves a batch by `change` and its medicine with it, in one guarded statement each — the
   * batch stays at or above 0, never filled past 9999 packs (× the medicine's units per pack), and
   * the medicine at or above 0. Returns the batch's medicine and whether it is deleted, or null when
   * a guard refuses (nothing moved).
   */
  async moveBatchStock(options: {
    batchId: number;
    change: number;
    userId: number | null;
  }): Promise<{ medicineId: number; isDeleted: boolean } | null> {
    const moved = sql`${medicine_batches.quantity} + ${options.change}`;
    const batches = await getRequestDatabase()
      .update(medicine_batches)
      .set({
        quantity: moved,
        updated_at: databaseUpdatedAtTimestamp(medicine_batches.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(
        and(
          eq(medicine_batches.id, options.batchId),
          sql`${moved} >= 0`,
          options.change > 0
            ? sql`${moved} <= ${MEDICINE_QUANTITY_MAX}::integer * (select ${medicines.units_per_pack} from ${medicines} where ${medicines.id} = ${medicine_batches.medicine_id})`
            : undefined,
        ),
      )
      .returning({ medicine_id: medicine_batches.medicine_id });
    const medicineId = batches[0]?.medicine_id;
    if (medicineId === undefined) return null;
    const total = sql`${medicines.quantity} + ${options.change}`;
    const rows = await getRequestDatabase()
      .update(medicines)
      .set({
        quantity: total,
        updated_at: databaseUpdatedAtTimestamp(medicines.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(and(eq(medicines.id, medicineId), sql`${total} >= 0`))
      .returning({ deleted_at: medicines.deleted_at });
    const medicine = rows[0];
    return medicine ? { medicineId, isDeleted: medicine.deleted_at !== null } : null;
  }

  /** The batches of a page's medicines with stock, earliest expiry first (11.D.6). */
  async findStockedBatches(options: {
    medicineIds: readonly number[];
    organizationId: number;
  }): Promise<MedicineBatchReadRow[]> {
    if (options.medicineIds.length === 0) return [];
    return getRequestDatabase()
      .select({
        medicine_id: medicine_batches.medicine_id,
        id: medicine_batches.public_id,
        batch_number: medicine_batches.batch_number,
        expiry_month: medicine_batches.expiry_month,
        quantity: medicine_batches.quantity,
        purchase_rate: medicine_batches.purchase_rate,
        mrp: medicine_batches.mrp,
        supplier_id: suppliers.public_id,
        is_expired: sql<boolean>`${medicine_batches.expiry_month} < ${thisMonthSql(options.organizationId)}`,
      })
      .from(medicine_batches)
      .leftJoin(suppliers, eq(suppliers.id, medicine_batches.supplier_id))
      .where(
        and(
          inArray(medicine_batches.medicine_id, [...options.medicineIds]),
          gt(medicine_batches.quantity, 0),
        ),
      )
      .orderBy(asc(medicine_batches.expiry_month), asc(medicine_batches.id));
  }

  /** The supplier prices of a page's medicines, lowest rate first (11.D.6). */
  async findPrices(medicineIds: readonly number[]): Promise<MedicineSupplierPriceReadRow[]> {
    if (medicineIds.length === 0) return [];
    return getRequestDatabase()
      .select({
        medicine_id: medicine_supplier_prices.medicine_id,
        supplier_id: suppliers.public_id,
        supplier_name: suppliers.name,
        rate: medicine_supplier_prices.rate,
        free_quantity: medicine_supplier_prices.free_quantity,
        lead_days: medicine_supplier_prices.lead_days,
      })
      .from(medicine_supplier_prices)
      .innerJoin(suppliers, eq(suppliers.id, medicine_supplier_prices.supplier_id))
      .where(
        and(
          inArray(medicine_supplier_prices.medicine_id, [...medicineIds]),
          isNull(suppliers.deleted_at),
        ),
      )
      .orderBy(asc(medicine_supplier_prices.rate), asc(suppliers.name));
  }

  /** MD13: replaces a medicine's supplier prices. */
  async replacePrices(options: {
    medicineId: number;
    organizationId: number;
    prices: readonly {
      supplier_id: number;
      rate: string;
      free_quantity: number;
      lead_days: number;
    }[];
  }): Promise<void> {
    const database = getRequestDatabase();
    await database
      .delete(medicine_supplier_prices)
      .where(eq(medicine_supplier_prices.medicine_id, options.medicineId));
    if (options.prices.length === 0) return;
    await database.insert(medicine_supplier_prices).values(
      options.prices.map((price) => ({
        ...price,
        medicine_id: options.medicineId,
        organization_id: options.organizationId,
      })),
    );
  }

  /**
   * MS14 (fix-medicine-stock-returns): tells the previous-release trigger that this transaction writes
   * what a pack cost, GST included, itself. Goes with the trigger (docs/reference/data/migrations.md).
   */
  async markCostsWithGst(): Promise<void> {
    await setLocalDatabaseConfig({
      databaseHandle: getRequestDatabase(),
      key: 'app.medicine_costs_with_gst',
      value: 'on',
    });
  }

  /** What one supplier charges for a pack of a medicine, or null when it has no price (MS8). */
  async findSupplierRate(options: {
    medicineId: number;
    supplierId: number;
  }): Promise<string | null> {
    const rows = await getRequestDatabase()
      .select({ rate: medicine_supplier_prices.rate })
      .from(medicine_supplier_prices)
      .where(
        and(
          eq(medicine_supplier_prices.medicine_id, options.medicineId),
          eq(medicine_supplier_prices.supplier_id, options.supplierId),
        ),
      )
      .limit(1);
    return rows[0]?.rate ?? null;
  }

  /** MD16: a received line refreshes what its supplier charges for the medicine. */
  async upsertPrice(options: {
    medicineId: number;
    supplierId: number;
    organizationId: number;
    rate: string;
  }): Promise<void> {
    await getRequestDatabase()
      .insert(medicine_supplier_prices)
      .values({
        medicine_id: options.medicineId,
        supplier_id: options.supplierId,
        organization_id: options.organizationId,
        rate: options.rate,
      })
      .onConflictDoUpdate({
        target: [medicine_supplier_prices.medicine_id, medicine_supplier_prices.supplier_id],
        set: {
          rate: options.rate,
          updated_at: databaseUpdatedAtTimestamp(medicine_supplier_prices.created_at),
        },
      });
  }

  /** Each page medicine's manufacturer — `id`, `name`, `tone` (11.D.6). */
  async findManufacturers(
    manufacturerIds: readonly number[],
  ): Promise<Map<number, { id: string; name: string; tone: string }>> {
    if (manufacturerIds.length === 0) return new Map();
    const rows = await getRequestDatabase()
      .select({
        key: manufacturers.id,
        id: manufacturers.public_id,
        name: manufacturers.name,
        tone: manufacturers.tone,
      })
      .from(manufacturers)
      .where(inArray(manufacturers.id, [...manufacturerIds]));
    return new Map(rows.map(({ key, ...manufacturer }) => [key, manufacturer]));
  }

  /**
   * MD14: sets (or clears, `percent` null) the near-expiry discount on every live medicine with a
   * batch whose month ends within `withinDays` — clearing takes the leftover ones too, of medicines
   * with no near-expiry pack left; returns how many changed.
   */
  async setNearExpiryDiscount(options: {
    organizationId: number;
    withinDays: number;
    percent: number | null;
    userId: number | null;
  }): Promise<number> {
    const rows = await getRequestDatabase()
      .update(medicines)
      .set({
        near_expiry_discount_percent: options.percent === null ? null : String(options.percent),
        updated_at: databaseUpdatedAtTimestamp(medicines.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(
        and(
          eq(medicines.organization_id, options.organizationId),
          isNull(medicines.deleted_at),
          or(
            expiringWithinSql(options.organizationId, options.withinDays),
            options.percent === null
              ? not(expiringWithinSql(options.organizationId, MEDICINE_NEAR_EXPIRY_DAYS))
              : undefined,
          ),
          sql`${medicines.near_expiry_discount_percent} is distinct from ${options.percent === null ? null : String(options.percent)}::numeric`,
        ),
      )
      .returning({ id: medicines.id });
    return rows.length;
  }

  /** MD15: the live medicine of that name (any case), or null — an order line's "add as typed". */
  async findLiveIdByName(options: {
    organizationId: number;
    name: string;
  }): Promise<number | null> {
    const rows = await getRequestDatabase()
      .select({ id: medicines.id })
      .from(medicines)
      .where(
        and(
          eq(medicines.organization_id, options.organizationId),
          isNull(medicines.deleted_at),
          sql`lower(${medicines.name}) = lower(${options.name})`,
        ),
      )
      .limit(1);
    return rows[0]?.id ?? null;
  }

  /** Medicines by id, deleted ones too — an order's kept lines name them. */
  async findAny(ids: readonly number[]): Promise<Map<number, BaseRecordRow>> {
    if (ids.length === 0) return new Map();
    const rows = (await getRequestDatabase()
      .select()
      .from(medicines)
      .where(inArray(medicines.id, [...ids]))) as BaseRecordRow[];
    return new Map(rows.map((row) => [row.id, row]));
  }

  /** Live medicines by id, for a sale (deleted ones absent). */
  async findLive(ids: readonly number[]): Promise<Map<number, BaseRecordRow>> {
    if (ids.length === 0) return new Map();
    const rows = (await getRequestDatabase()
      .select()
      .from(medicines)
      .where(
        and(inArray(medicines.id, [...ids]), isNull(medicines.deleted_at)),
      )) as BaseRecordRow[];
    return new Map(rows.map((row) => [row.id, row]));
  }
}
