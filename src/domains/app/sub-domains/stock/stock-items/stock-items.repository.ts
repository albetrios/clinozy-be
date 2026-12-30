import { and, asc, eq, gte, inArray, isNotNull, isNull, type SQL, sql } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  BaseRecordRepository,
  type BaseRecordRow,
  nullsLastSortKeys,
} from '@/domains/app/base-record.repository.js';
import { STOCK_ITEM_LEVEL } from './stock-items.constants.js';
import { stock_items } from './stock-items.schema.js';

/** S6: how many days the stock lasts at the weekly usage — null without usage. */
const LASTS_DAYS = sql`CASE WHEN ${stock_items.usage_per_week} > 0 THEN floor(${stock_items.quantity} / ${stock_items.usage_per_week} * 7) END`;

/** S6: the condition of one derived stock level — `out` at 0, `low` up to the minimum, else `ok`. */
function stockLevelCondition(level: string): SQL {
  if (level === STOCK_ITEM_LEVEL.OUT) return sql`${stock_items.quantity} = 0`;
  if (level === STOCK_ITEM_LEVEL.LOW) {
    return sql`(${stock_items.quantity} > 0 AND ${stock_items.quantity} <= ${stock_items.min_quantity})`;
  }
  return sql`(${stock_items.quantity} > 0 AND ${stock_items.quantity} > ${stock_items.min_quantity})`;
}

/**
 * One change to an item's balance — amounts as decimal text, signed on a `change`:
 *
 * - `units` — typed in the item's units (three decimals); taking what the balance shows at three
 *   decimals takes all of it (0.667 of 0.666666667).
 * - `measure` — typed in the item's measure (10 g of a 30 g tube), added to what the balance is in it.
 * - `exact` — another movement's own change, taken back.
 * - `count_units`, `count_measure` — the balance is what was counted; a count of what the balance
 *   shows changes nothing, but 0 counted is 0, whatever trace was left.
 */
export type StockMove =
  | { kind: 'units' | 'measure' | 'exact'; change: string }
  | { kind: 'count_units' | 'count_measure'; counted: string };

/** What a move did: the change it made and the balance it left, as decimal text. */
export interface StockMoveResult {
  change: string;
  after: string;
}

/** The balance in the item's measure, to three decimals — 0.666666667 of a 30 g tube is 20 g. */
const BALANCE_IN_MEASURE = sql`round(${stock_items.quantity} * ${stock_items.size_per_unit}, 3)`;

/** The balance a move leaves, before the guard (below 0 is refused). */
function balanceAfter(move: StockMove): SQL {
  const { quantity, size_per_unit } = stock_items;
  if ('counted' in move) {
    if (Number(move.counted) === 0) return sql`0::numeric`;
    const counted = sql`${move.counted}::numeric`;
    return move.kind === 'count_units'
      ? sql`case when round(${quantity}, 3) = ${counted} then ${quantity} else ${counted} end`
      : sql`case when ${BALANCE_IN_MEASURE} = ${counted} then ${quantity} else round(${counted} / ${size_per_unit}, 9) end`;
  }
  const change = sql`${move.change}::numeric`;
  if (move.kind === 'measure') {
    return sql`round((${BALANCE_IN_MEASURE} + ${change}) / ${size_per_unit}, 9)`;
  }
  const moved = sql`${quantity} + ${change}`;
  // Taking back thirds can leave the last of nine decimals over: a whole amount is whole again
  const settled = sql`case when abs(${moved} - round(${moved}, 3)) < 0.00000001 then round(${moved}, 3) else ${moved} end`;
  if (move.kind === 'exact') return settled;
  return sql`case when round(${quantity}, 3) = -(${change}) then 0 else ${settled} end`;
}

/**
 * Persistence for `app.stock_items` (launch ROUTE #137, routes-final 9.A) — the shared app record
 * reads and writes, plus the guarded balance every movement moves (S5) and the latest purchase
 * rate (S10).
 *
 * @remarks
 * - **Algorithm:** `q` on the name or the number (`#167`); sorts `name` (default, A–Z),
 *   `stock_item_number`, `category` (then name), `quantity`, `lasts_days` (none last) and
 *   `created_at`; the `stock_level` filter is derived (`out` · `low` · `ok`), and so is
 *   `lasts_days_to` (lasts at most that many days — none without usage, D81). The balance moves in
 *   one guarded statement on its locked row — never below 0 — and leaves `updated_at` alone: a
 *   movement is not a change to the item's details (D43 stays about them).
 */
export class StockItemsRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: stock_items,
      entity: 'stockItem',
      searchColumns: ['name'],
      numberColumn: 'stock_item_number',
      sortColumns: { created_at: 'created_at', name: 'text' },
      sortKeys: {
        stock_item_number: { keys: [{ value: 'stock_item_number' }], defaultOrder: 'desc' },
        category: { keys: [{ value: 'category' }, { value: 'name' }], defaultOrder: 'asc' },
        quantity: { keys: [{ value: 'quantity' }], defaultOrder: 'asc' },
        // An item without a weekly usage comes last in either order
        lasts_days: {
          keys: nullsLastSortKeys({
            value: () => LASTS_DAYS,
            sqlType: 'numeric',
            empty: sql`0::numeric`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
      },
      derivedFilters: {
        stock_level: (value) =>
          sql`(${sql.join(
            (value as string[]).map((level) => stockLevelCondition(level)),
            sql` OR `,
          )})`,
        // D81: runs out within N days — an item without a weekly usage never does
        lasts_days_to: (value) => sql`${LASTS_DAYS} <= ${value as number}`,
      },
      defaultSort: 'name',
      defaultOrder: 'asc',
    });
  }

  /**
   * S5: moves a live item's balance ({@link StockMove}) — the change and the balance it left, or
   * null when it would go below 0 (or the item is gone).
   *
   * @remarks
   * - **Algorithm:** the row is taken `FOR UPDATE`, so the balance the change is measured from is
   *   the one the update moves; the change is their difference, so an item's changes always add up
   *   to its balance.
   */
  async moveQuantity(options: { id: number; move: StockMove }): Promise<StockMoveResult | null> {
    const before = await this.lockQuantity(options.id);
    if (before === null) return null;
    const after = balanceAfter(options.move);
    const rows = await getRequestDatabase()
      .update(stock_items)
      .set({
        quantity: after,
        quantity_version: sql`${stock_items.quantity_version} + 1`,
      } as never)
      .where(and(eq(stock_items.id, options.id), isNull(stock_items.deleted_at), gte(after, 0)))
      .returning({
        change: sql<string>`(${stock_items.quantity} - ${before}::numeric)::text`,
        after: stock_items.quantity,
      });
    return rows[0] ?? null;
  }

  /** S5: a live item's balance, its row taken `FOR UPDATE` until the transaction ends (null when gone). */
  async lockQuantity(id: number): Promise<string | null> {
    const rows = await getRequestDatabase()
      .select({ quantity: stock_items.quantity })
      .from(stock_items)
      .where(and(eq(stock_items.id, id), isNull(stock_items.deleted_at)))
      .for('update');
    return rows[0]?.quantity ?? null;
  }

  /**
   * The balances of live items by id, for a count's system quantities (S9): what each shows at three
   * decimals, whether anything at all is left, and how many times it was moved. Taken in id order,
   * as a purchase's receipts are, so writes of the same items at the same moment wait for each other
   * instead of locking each other out.
   */
  async findQuantities(
    ids: readonly number[],
  ): Promise<Map<number, { name: string; shown: string; hasStock: boolean; version: number }>> {
    if (ids.length === 0) return new Map();
    const rows = await getRequestDatabase()
      .select({
        id: stock_items.id,
        name: stock_items.name,
        shown: sql<string>`round(${stock_items.quantity}, 3)::text`,
        hasStock: sql<boolean>`${stock_items.quantity} > 0`,
        version: stock_items.quantity_version,
      })
      .from(stock_items)
      .where(and(inArray(stock_items.id, [...ids]), isNull(stock_items.deleted_at)))
      .orderBy(asc(stock_items.id))
      .for('update');
    return new Map(rows.map(({ id, ...balance }) => [id, balance]));
  }

  /**
   * The shared update — except that a change of nothing on the item itself (its count alone, which
   * is a movement) leaves the row, and so its `updated_at`, as it is (D43).
   */
  override async update(
    ...[id, values, ...rest]: Parameters<BaseRecordRepository['update']>
  ): Promise<BaseRecordRow | null> {
    return Object.keys(values).length === 0 ? this.findById(id) : super.update(id, values, ...rest);
  }

  /** The names of the organization's deleted items among these public ids — to name what is gone. */
  async findDeletedNames(options: {
    organizationId: number;
    publicIds: readonly string[];
  }): Promise<string[]> {
    if (options.publicIds.length === 0) return [];
    const rows = await getRequestDatabase()
      .select({ name: stock_items.name })
      .from(stock_items)
      .where(
        and(
          eq(stock_items.organization_id, options.organizationId),
          inArray(stock_items.public_id, [...options.publicIds]),
          isNotNull(stock_items.deleted_at),
        ),
      )
      .orderBy(asc(stock_items.name));
    return rows.map((row) => row.name);
  }

  /** S10: the latest purchase line's rate. */
  async setLastRate(options: { id: number; rate: string }): Promise<void> {
    await getRequestDatabase()
      .update(stock_items)
      .set({ last_rate: options.rate })
      .where(eq(stock_items.id, options.id));
  }
}
