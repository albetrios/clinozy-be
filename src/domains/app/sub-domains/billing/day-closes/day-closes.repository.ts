import { and, asc, desc, eq, gt, inArray, isNull, lt, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import type { PostgresDatabaseHandle } from '@/infrastructure/database/utils/database-handle.types.js';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { databaseUpdatedAtTimestamp } from '@/shared/utils/infrastructure/database-timestamp.util.js';
import { paiseOf, rupees, toAmount } from '@/shared/utils/validation/record-fields.util.js';
import { BaseRecordRepository } from '@/domains/app/base-record.repository.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { PAYMENT_DIRECTION } from '@/domains/app/sub-domains/billing/payments/payments.constants.js';
import {
  membershipOfUserSql,
  paymentDay,
} from '@/domains/app/sub-domains/billing/payments/payments.repository.js';
import { payments } from '@/domains/app/sub-domains/billing/payments/payments.schema.js';
import {
  DAY_CLOSE_EVENT_KIND,
  DAY_CLOSE_OPENING_SOURCE,
  DAY_CLOSE_STATUS,
} from './day-closes.constants.js';
import { day_close_events, day_closes } from './day-closes.schema.js';

/** A day's live money (B25, B27): cash in and out, the net by mode, how many entries. */
export interface DayCloseFigures {
  cash_in: number;
  cash_out: number;
  net: { cash: number; upi: number; card: number; credit: number };
  entry_count: number;
}

/** One member's entries of a day (who recorded them). */
export interface DayCloseMemberTotal {
  membership_id: string | null;
  count: number;
  amount: number;
}

/** A day-close event as a page reads it (B27): what happened, and the figures it kept. */
export interface DayCloseEventRow {
  day_close_id: number;
  id: string;
  kind: string;
  text: string | null;
  counted_cash: string | null;
  expected_cash: string | null;
  difference_reason: string | null;
  opening_cash: string | null;
  membership_id: string | null;
  occurred_at: Date;
}

/** No money moved that day. */
export const EMPTY_DAY_CLOSE_FIGURES: DayCloseFigures = {
  cash_in: 0,
  cash_out: 0,
  net: { cash: 0, upi: 0, card: 0, credit: 0 },
  entry_count: 0,
};

/** `+amount` received, `−amount` paid — a split column as the day's net. */
function signed(column: AnyPgColumn) {
  return sql`case when ${payments.direction} = ${PAYMENT_DIRECTION.RECEIVED} then ${column} else -${column} end`;
}

/** A numeric aggregate read back as a number. */
function numberOf(value: unknown): number {
  return Number(value ?? 0);
}

/**
 * The figures an event keeps (bugs 81, 77): a close's count, expected cash and reason; an opening's
 * cash (`opened`, `recounted`, `carried`). Each is kept as it was then — a later reopen or close
 * never changes an earlier event.
 */
export interface DayCloseEventFigures {
  countedCash?: number | null;
  expectedCash?: number | null;
  differenceReason?: string | null;
  openingCash?: number | null;
}

/** What a step records of a day (B27). */
export interface DayCloseEventInsert extends DayCloseEventFigures {
  organizationId: number;
  dayCloseId: number;
  kind: string;
  text: string | null;
  membershipId: number | null;
  userId: number | null;
}

/** A money figure as its `numeric(12,2)` column takes it (null stays null). */
function moneyColumn(value: number | null | undefined): string | null {
  return value === null || value === undefined ? null : (paiseOf(value) / 100).toFixed(2);
}

/** B25: the counted cash of a branch's last closed day before `before` — the carried opening. */
export async function selectLastCount(
  database: PostgresDatabaseHandle,
  options: { branchId: number; before: string },
): Promise<DayCloseLastCount | null> {
  const rows = await database
    .select({ counted: day_closes.counted_cash, closeDate: day_closes.close_date })
    .from(day_closes)
    .where(
      and(
        eq(day_closes.branch_id, options.branchId),
        eq(day_closes.status, DAY_CLOSE_STATUS.CLOSED),
        lt(day_closes.close_date, options.before),
      ),
    )
    .orderBy(desc(day_closes.close_date))
    .limit(1);
  return rows[0]
    ? { closeDate: String(rows[0].closeDate), countedCash: numberOf(rows[0].counted) }
    : null;
}

/** A branch's last closed day before a date and its count — where a carried opening comes from. */
export interface DayCloseLastCount {
  closeDate: string;
  countedCash: number;
}

/** Bug 77: the text of a `carried` event — the new opening, the day it came from, the old one. */
export function carriedEventText(options: {
  countedCash: number;
  from: string;
  was: number;
}): string {
  return `Opening ${rupees(options.countedCash)}, carried from ${options.from} (was ${rupees(options.was)})`;
}

/**
 * The live money of each day close (B25, B27): its branch's live payments whose organization date
 * of `paid_at` is the day — cash in and out, the net by mode, the entries.
 */
export async function selectDayCloseFigures(
  database: PostgresDatabaseHandle,
  options: { dayCloseIds: readonly number[]; organizationId: number },
): Promise<Map<number, DayCloseFigures>> {
  if (options.dayCloseIds.length === 0) return new Map();
  const received = sql`${payments.direction} = ${PAYMENT_DIRECTION.RECEIVED}`;
  const rows = await database
    .select({
      id: day_closes.id,
      cash_in: sql<string>`coalesce(sum(case when ${received} then ${payments.cash_amount} else 0 end), 0)`,
      cash_out: sql<string>`coalesce(sum(case when ${received} then 0 else ${payments.cash_amount} end), 0)`,
      cash: sql<string>`coalesce(sum(${signed(payments.cash_amount)}), 0)`,
      upi: sql<string>`coalesce(sum(${signed(payments.upi_amount)}), 0)`,
      card: sql<string>`coalesce(sum(${signed(payments.card_amount)}), 0)`,
      credit: sql<string>`coalesce(sum(${signed(payments.credit_amount)}), 0)`,
      entry_count: sql<number>`count(*)::int`,
    })
    .from(day_closes)
    .innerJoin(
      payments,
      and(
        eq(payments.branch_id, day_closes.branch_id),
        isNull(payments.deleted_at),
        sql`${paymentDay(options.organizationId)} = ${day_closes.close_date}`,
      ),
    )
    .where(inArray(day_closes.id, [...options.dayCloseIds]))
    .groupBy(day_closes.id);
  return new Map(
    rows.map((row) => [
      row.id,
      {
        cash_in: numberOf(row.cash_in),
        cash_out: numberOf(row.cash_out),
        net: {
          cash: numberOf(row.cash),
          upi: numberOf(row.upi),
          card: numberOf(row.card),
          credit: numberOf(row.credit),
        },
        entry_count: row.entry_count,
      },
    ]),
  );
}

/** B27: records one thing that happened to a day. */
export async function insertDayCloseEvent(
  database: PostgresDatabaseHandle,
  options: DayCloseEventInsert,
): Promise<void> {
  await database.insert(day_close_events).values({
    public_id: generatePublicId('dayCloseEvent'),
    organization_id: options.organizationId,
    day_close_id: options.dayCloseId,
    kind: options.kind,
    text: options.text,
    counted_cash: moneyColumn(options.countedCash),
    expected_cash: moneyColumn(options.expectedCash),
    difference_reason: options.differenceReason ?? null,
    opening_cash: moneyColumn(options.openingCash),
    membership_id: options.membershipId,
    created_by_user_id: options.userId,
    // A carry lands when an earlier day's close does, which may have waited on this day's opening:
    // its time is the moment it was written, so the log never reads it before the opening.
    ...(options.kind === DAY_CLOSE_EVENT_KIND.CARRIED
      ? { occurred_at: sql`clock_timestamp()` }
      : {}),
  });
}

/**
 * Bug 77: takes the branch's nearest day close before `before` `FOR SHARE`, so an opening read
 * while that day is being closed waits for its count (the close holds it `FOR UPDATE`).
 *
 * @remarks
 * - **Algorithm:** one `SELECT … ORDER BY close_date DESC LIMIT 1 FOR SHARE`, whatever its status:
 *   the nearest row is the one whose close would carry to the new day first.
 * - **Failure modes:** none of its own; waits while that day's close or reopen is in flight.
 */
export async function lockDayBefore(
  database: PostgresDatabaseHandle,
  options: { branchId: number; before: string },
): Promise<void> {
  await database
    .select({ id: day_closes.id })
    .from(day_closes)
    .where(
      and(eq(day_closes.branch_id, options.branchId), lt(day_closes.close_date, options.before)),
    )
    .orderBy(desc(day_closes.close_date))
    .limit(1)
    .for('share');
}

/** Who carries a closed day's count forward (bug 77). */
export interface DayCloseCarry {
  organizationId: number;
  branchId: number;
  /** The day just closed. */
  closeDate: string;
  countedCash: number;
  /** The person who closed it, or null for the auto-close. */
  membershipId: number | null;
  userId: number | null;
}

/**
 * Bug 77 (DC13): carries a just-closed day's count to the later open days whose opening was
 * carried, up to the branch's next closed day — so a day started before the day before it was
 * closed opens with that day's count, not an older one. Returns how many openings changed.
 *
 * @remarks
 * - **Algorithm:** walks the branch's later days in date order, one at a time: the next row is
 *   read, and an open one taken `FOR UPDATE` and read again (a close in flight on it wins — then it
 *   is closed and the walk stops). A carried opening that differs takes the count, with a `carried`
 *   event; a recounted one keeps its own and the walk goes on past it; the first closed day ends
 *   it, unlocked. Every day lock in the app is taken in date order — a payment edit's two days, a
 *   reversal's (its own day first when it is dated before its payment's), the day before an opening
 *   — so the walk cannot deadlock with a payment, a reversal or an opening. A day reopening holds
 *   itself, then the day before it `FOR SHARE`: the walk reads it closed until that commits, so it
 *   never waits on it.
 * - **Failure modes:** none of its own; waits while a later day's payment or close is in flight.
 * - **Side effects:** updates `app.day_closes.opening_cash`; inserts `carried` events.
 */
export async function carryCountedCash(
  database: PostgresDatabaseHandle,
  carry: DayCloseCarry,
): Promise<number> {
  let after = carry.closeDate;
  let changed = 0;
  for (;;) {
    const [next] = await database
      .select({ id: day_closes.id, closeDate: day_closes.close_date, status: day_closes.status })
      .from(day_closes)
      .where(and(eq(day_closes.branch_id, carry.branchId), gt(day_closes.close_date, after)))
      .orderBy(asc(day_closes.close_date))
      .limit(1);
    if (next === undefined || next.status !== DAY_CLOSE_STATUS.OPEN) return changed;
    const [day] = await database
      .select({
        status: day_closes.status,
        source: day_closes.opening_source,
        opening: day_closes.opening_cash,
      })
      .from(day_closes)
      .where(eq(day_closes.id, next.id))
      .for('update');
    if (day === undefined || day.status !== DAY_CLOSE_STATUS.OPEN) return changed;
    after = next.closeDate;
    const opening = toAmount(day.opening) ?? 0;
    if (
      day.source !== DAY_CLOSE_OPENING_SOURCE.CARRIED ||
      paiseOf(opening) === paiseOf(carry.countedCash)
    ) {
      continue;
    }
    await database
      .update(day_closes)
      .set({
        opening_cash: moneyColumn(carry.countedCash),
        updated_at: databaseUpdatedAtTimestamp(day_closes.created_at),
        updated_by_user_id: carry.userId,
      } as never)
      .where(eq(day_closes.id, next.id));
    await insertDayCloseEvent(database, {
      organizationId: carry.organizationId,
      dayCloseId: next.id,
      kind: DAY_CLOSE_EVENT_KIND.CARRIED,
      text: carriedEventText({
        countedCash: carry.countedCash,
        from: carry.closeDate,
        was: opening,
      }),
      openingCash: carry.countedCash,
      membershipId: carry.membershipId,
      userId: carry.userId,
    });
    changed += 1;
  }
}

/**
 * Persistence for `app.day_closes` and `app.day_close_events` (launch ROUTE #136, routes-final
 * 8.E) — the shared app record reads and writes, plus the day's live money, the close's lock and
 * what happened.
 *
 * @remarks
 * - **Algorithm:** sorts `close_date` (newest first) and `created_at`. A day's payments are its
 *   branch's live payments whose organization date of `paid_at` is the day (B6) — one grouped read
 *   per page. Closing reads the day close `FOR UPDATE`, so a payment write (which reads it
 *   `FOR SHARE`) and a close never interleave; a close then carries its count forward
 *   ({@link carryCountedCash}) and an opening first takes the day before it `FOR SHARE`
 *   ({@link lockDayBefore}) — bug 77.
 */
export class DayClosesRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: day_closes,
      entity: 'dayClose',
      searchColumns: [],
      sortColumns: { created_at: 'created_at', close_date: 'text' },
      defaultSort: 'close_date',
      defaultOrder: 'desc',
    });
  }

  /** B6: takes a day close `FOR UPDATE` — payment writes on that day wait for the close. */
  async lockForClose(id: number): Promise<void> {
    await getRequestDatabase()
      .select({ id: day_closes.id })
      .from(day_closes)
      .where(eq(day_closes.id, id))
      .for('update');
  }

  /** B25: a branch's last closed day before `before` and its count — the carried opening. */
  async findLastCount(options: {
    branchId: number;
    before: string;
  }): Promise<DayCloseLastCount | null> {
    return selectLastCount(getRequestDatabase(), options);
  }

  /** Bug 77: takes the branch's nearest day before `before` `FOR SHARE` ({@link lockDayBefore}). */
  async lockDayBefore(options: { branchId: number; before: string }): Promise<void> {
    await lockDayBefore(getRequestDatabase(), options);
  }

  /** Bug 77: carries a closed day's count to the later carried openings ({@link carryCountedCash}). */
  async carryCountedCash(carry: DayCloseCarry): Promise<number> {
    return carryCountedCash(getRequestDatabase(), carry);
  }

  /** The live money of each day close on a page (B25, B27). */
  async findFigures(
    dayCloseIds: readonly number[],
    organizationId: number,
  ): Promise<Map<number, DayCloseFigures>> {
    return selectDayCloseFigures(getRequestDatabase(), { dayCloseIds, organizationId });
  }

  /** Each day's entries by who recorded them — the member's live membership, newest first by amount. */
  async findMemberTotals(
    dayCloseIds: readonly number[],
    organizationId: number,
  ): Promise<Map<number, DayCloseMemberTotal[]>> {
    if (dayCloseIds.length === 0) return new Map();
    const membership = membershipOfUserSql({
      organizationId,
      userColumn: payments.created_by_user_id,
    });
    const rows = await getRequestDatabase()
      .select({
        id: day_closes.id,
        membership_id: membership,
        count: sql<number>`count(*)::int`,
        amount: sql<string>`sum(case when ${payments.direction} = ${PAYMENT_DIRECTION.RECEIVED} then ${payments.amount} else -${payments.amount} end)`,
      })
      .from(day_closes)
      .innerJoin(
        payments,
        and(
          eq(payments.branch_id, day_closes.branch_id),
          isNull(payments.deleted_at),
          sql`${paymentDay(organizationId)} = ${day_closes.close_date}`,
        ),
      )
      .where(inArray(day_closes.id, [...dayCloseIds]))
      .groupBy(day_closes.id, payments.created_by_user_id)
      .orderBy(asc(day_closes.id), desc(sql`count(*)`));
    const totals = new Map<number, DayCloseMemberTotal[]>();
    for (const row of rows) {
      totals.set(row.id, [
        ...(totals.get(row.id) ?? []),
        { membership_id: row.membership_id, count: row.count, amount: numberOf(row.amount) },
      ]);
    }
    return totals;
  }

  /** B27: records one thing that happened to a day. */
  async insertEvent(options: DayCloseEventInsert): Promise<void> {
    await insertDayCloseEvent(getRequestDatabase(), options);
  }

  /** What happened to each day on a page, oldest first (B27). */
  async findEvents(dayCloseIds: readonly number[]): Promise<Map<number, DayCloseEventRow[]>> {
    if (dayCloseIds.length === 0) return new Map();
    const rows = await getRequestDatabase()
      .select({
        day_close_id: day_close_events.day_close_id,
        id: day_close_events.public_id,
        kind: day_close_events.kind,
        text: day_close_events.text,
        counted_cash: day_close_events.counted_cash,
        expected_cash: day_close_events.expected_cash,
        difference_reason: day_close_events.difference_reason,
        opening_cash: day_close_events.opening_cash,
        membership_id: memberships.public_id,
        occurred_at: day_close_events.occurred_at,
      })
      .from(day_close_events)
      .leftJoin(memberships, eq(memberships.id, day_close_events.membership_id))
      .where(inArray(day_close_events.day_close_id, [...dayCloseIds]))
      .orderBy(asc(day_close_events.occurred_at), asc(day_close_events.id));
    const events = new Map<number, DayCloseEventRow[]>();
    for (const row of rows) {
      events.set(row.day_close_id, [...(events.get(row.day_close_id) ?? []), row]);
    }
    return events;
  }
}
