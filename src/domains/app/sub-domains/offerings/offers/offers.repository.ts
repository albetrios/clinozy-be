import { and, desc, eq, inArray, isNull, type SQL, sql } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  BaseRecordRepository,
  type BaseRecordLinkTable,
} from '@/domains/app/base-record.repository.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { branches } from '@/domains/app/sub-domains/branches/branches.schema.js';
import { offerings } from '@/domains/app/sub-domains/offerings/offerings.schema.js';
import { OFFERING_SESSION_CATEGORY_VALUES } from '@/domains/app/sub-domains/offerings/offerings.constants.js';
import { offers, offer_offerings, offer_branches } from './offers.schema.js';
import {
  OFFER_KIND,
  OFFER_STATUS,
  OFFER_STATUS_VALUES,
  type OfferStatus,
} from './offers.constants.js';
import type { OfferCandidate } from './offers.types.js';

/** The `offering_ids` link of an offer (`app.offer_offerings`) — 1–50 active offerings (O12). */
export const OFFER_OFFERINGS_LINK: BaseRecordLinkTable = {
  table: offer_offerings,
  ownerColumn: 'offer_id',
  targetColumn: 'offering_id',
  targetTable: offerings,
};

/** The `branch_ids` link of an offer (`app.offer_branches`) — none = every branch (O5). */
export const OFFER_BRANCHES_LINK: BaseRecordLinkTable = {
  table: offer_branches,
  ownerColumn: 'offer_id',
  targetColumn: 'branch_id',
  targetTable: branches,
};

/** The organization's today in SQL — an offer's status turns at the organization's midnight (D41). */
function organizationToday(organizationId: number): SQL {
  return sql`(now() AT TIME ZONE (select ${organizations.timezone} from ${organizations} where ${organizations.id} = ${organizationId}))::date`;
}

/** A status's place in the list's default order (Live → Scheduled → Paused → Ended, O10). */
function statusRank(status: OfferStatus): number {
  return OFFER_STATUS_VALUES.indexOf(status);
}

/**
 * An offer's derived status as its rank, in SQL — the same rule as `offerStatusOn`: paused when
 * switched off, else scheduled before its start, ended after its end, live in between.
 */
function statusRankSql(organizationId: number): SQL {
  const today = organizationToday(organizationId);
  return sql`case
    when not ${offers.is_active} then ${sql.raw(String(statusRank(OFFER_STATUS.PAUSED)))}
    when ${offers.starts_on} > ${today} then ${sql.raw(String(statusRank(OFFER_STATUS.SCHEDULED)))}
    when ${offers.ends_on} < ${today} then ${sql.raw(String(statusRank(OFFER_STATUS.ENDED)))}
    else ${sql.raw(String(statusRank(OFFER_STATUS.LIVE)))} end`;
}

/**
 * Persistence for `app.offers` — the shared app record reads and writes, on its table. The list's
 * default order is the derived status (Live → Scheduled → Paused → Ended), newest first inside
 * each (O10); `sort=starts_on` keeps offers without a start (an empty start sorts earliest).
 */
export class OffersRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: offers,
      entity: 'offer',
      searchColumns: ['name', 'code'],
      sortColumns: { created_at: 'created_at', name: 'text' },
      sortKeys: {
        status: {
          keys: [
            { value: statusRankSql, sqlType: 'integer' },
            { value: 'created_at', reversed: true },
          ],
          defaultOrder: 'asc',
        },
        starts_on: {
          keys: [
            {
              value: () => sql`coalesce(${offers.starts_on}, '-infinity'::date)`,
              sqlType: 'date',
            },
          ],
          defaultOrder: 'desc',
        },
      },
      derivedFilters: {
        status: (value, organizationId) =>
          sql`${statusRankSql(organizationId)} = ${sql.raw(String(statusRank(value as OfferStatus)))}`,
      },
      defaultSort: 'status',
      defaultOrder: 'desc',
    });
  }

  /**
   * The offers that name each offering — the candidates a bill and the offerings list's "Billed
   * today" weigh (M26, routes-final §3.10) — by offering id, newest first, each with the branches
   * it runs at (none = every branch, O5). Which run at a branch is `offersRunningAt`'s to decide,
   * which are live on a day `billedPriceOf`'s.
   *
   * @remarks
   * - **Algorithm:** one read for every offering of a page or a bill (no read per offering): the
   *   live (not deleted) offers joined through `app.offer_offerings`, their branches aggregated.
   * - **Failure modes:** none; an offering without offers is absent from the map.
   */
  async findOfferCandidates(
    offeringIds: readonly number[],
  ): Promise<Map<number, OfferCandidate[]>> {
    const candidates = new Map<number, OfferCandidate[]>();
    if (offeringIds.length === 0) return candidates;
    const rows = await getRequestDatabase()
      .select({
        offering_id: offer_offerings.offering_id,
        id: offers.public_id,
        kind: offers.kind,
        value: offers.value,
        starts_on: offers.starts_on,
        ends_on: offers.ends_on,
        is_active: offers.is_active,
        branch_ids: sql<
          (number | string)[]
        >`coalesce((select array_agg(${offer_branches.branch_id}) from ${offer_branches} where ${offer_branches.offer_id} = ${offers.id}), '{}')`,
      })
      .from(offer_offerings)
      .innerJoin(offers, eq(offers.id, offer_offerings.offer_id))
      .where(
        and(
          inArray(offer_offerings.offering_id, [...new Set(offeringIds)]),
          isNull(offers.deleted_at),
        ),
      )
      .orderBy(desc(offers.created_at), desc(offers.id));
    for (const { offering_id, value, branch_ids, ...offer } of rows) {
      candidates.set(offering_id, [
        ...(candidates.get(offering_id) ?? []),
        { ...offer, value: Number(value), branch_ids: branch_ids.map(Number) },
      ]);
    }
    return candidates;
  }

  /**
   * The offerings among `offeringIds` (sent ids, or the ones linked to `offerId`) whose category
   * sells no sessions (a product, a consultation — PK4): an extra-sessions offer gives them
   * nothing (it-23 bug 182). Answers their public ids; a deleted offering is never billed, so it
   * never counts.
   *
   * @remarks
   * - **Algorithm:** one read of `app.offerings` — by id within the organization, or
   *   through `app.offer_offerings` for an offer's saved links — that keeps every named offering,
   *   deleted or not, `FOR SHARE` until the write commits; the deleted ones are dropped after the
   *   read. A category change or a restore of one at the same moment (each locks the offering
   *   `FOR UPDATE` first, then reads the offers unlocked) waits for the offer, or the offer waits
   *   and reads the new category or the restored row. Those two doors take no offer lock, so the
   *   one lock order (offer, then its offerings) holds and no deadlock can form. The session
   *   categories are `OFFERING_SESSION_CATEGORY_VALUES`.
   * - **Failure modes:** none.
   */
  async findOfferingsWithoutSessions(
    options:
      | { organizationId: number; offeringIds: readonly number[] }
      | { organizationId: number; offerId: number },
  ): Promise<string[]> {
    const database = getRequestDatabase();
    const inOrganization = eq(offerings.organization_id, options.organizationId);
    if (!('offerId' in options) && options.offeringIds.length === 0) return [];
    const which =
      'offerId' in options
        ? inArray(
            offerings.id,
            database
              .select({ id: offer_offerings.offering_id })
              .from(offer_offerings)
              .where(eq(offer_offerings.offer_id, options.offerId)),
          )
        : inArray(offerings.id, [...new Set(options.offeringIds)]);
    // Deleted ones locked too (filtered after the read): a restore at the same moment waits.
    const named = await database
      .select({
        public_id: offerings.public_id,
        category: offerings.category,
        deleted_at: offerings.deleted_at,
      })
      .from(offerings)
      .where(and(which, inOrganization))
      .for('share');
    return named
      .filter(
        (row) =>
          row.deleted_at === null &&
          !(OFFERING_SESSION_CATEGORY_VALUES as readonly string[]).includes(row.category),
      )
      .map((row) => row.public_id);
  }

  /**
   * Whether a live or scheduled extra-sessions offer names the offering (switched on, not ended
   * on the organization's today, not deleted) — a category change to one that sells no sessions
   * would leave its free session unpaid (it-23 bug 182).
   *
   * @remarks
   * - **Algorithm:** one `exists` read through `app.offer_offerings`, the end date against the
   *   organization's today in SQL (the offers list's own status day, D41).
   * - **Failure modes:** none.
   */
  async hasRunningExtraOffer(options: {
    organizationId: number;
    offeringId: number;
  }): Promise<boolean> {
    const today = organizationToday(options.organizationId);
    const rows = await getRequestDatabase()
      .select({ id: offers.id })
      .from(offer_offerings)
      .innerJoin(offers, eq(offers.id, offer_offerings.offer_id))
      .where(
        and(
          eq(offer_offerings.offering_id, options.offeringId),
          eq(offers.kind, OFFER_KIND.EXTRA),
          eq(offers.is_active, true),
          isNull(offers.deleted_at),
          sql`(${offers.ends_on} is null or ${offers.ends_on} >= ${today})`,
        ),
      )
      .limit(1);
    return rows.length > 0;
  }
}
