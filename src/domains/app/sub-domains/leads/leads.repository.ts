import { and, eq, inArray, isNull, ne, sql, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  BaseRecordRepository,
  type BaseRecordLinkTable,
  inVisibleBranches,
  nullsLastSortKeys,
} from '@/domains/app/base-record.repository.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { APPOINTMENT_MOVABLE_STATUS_VALUES } from '@/domains/app/sub-domains/appointments/appointments.constants.js';
import { appointments } from '@/domains/app/sub-domains/appointments/appointments.schema.js';
import { contacts } from '@/domains/app/sub-domains/contacts/contacts.schema.js';
import {
  contactLinkedAgeCondition,
  contactLinkedSearchCondition,
} from '@/domains/app/sub-domains/contacts/contacts.repository.js';
import type {
  ContactAgeRange,
  ContactLinkedSearch,
} from '@/domains/app/sub-domains/contacts/contacts.validator.js';
import { databaseUpdatedAtTimestamp } from '@/shared/utils/infrastructure/database-timestamp.util.js';
import {
  LEAD_INVOLVED_MEMBERSHIPS_MAX,
  LEAD_OPEN_STATUS_VALUES,
  LEAD_OWNERSHIP,
  LEAD_STATUS,
  LEAD_WIN_BACK_DAYS,
  LEAD_WIN_BACK_STATUS_VALUES,
} from './leads.constants.js';
import { leads, lead_involved_memberships } from './leads.schema.js';

/** The `involved_membership_ids` link of a lead (`app.lead_involved_memberships`, L2). */
export const LEAD_INVOLVED_MEMBERSHIPS_LINK: BaseRecordLinkTable = {
  table: lead_involved_memberships,
  ownerColumn: 'lead_id',
  targetColumn: 'membership_id',
  targetTable: memberships,
};

/** A lead's status is one of the open ones (L6). */
const isOpenStatus = sql`${leads.status} in (${sql.join(
  LEAD_OPEN_STATUS_VALUES.map((status) => sql`${status}`),
  sql`, `,
)})`;

/**
 * The contact has a booking still to happen (L11): a live appointment that is scheduled or
 * confirmed (the movable statuses) — its date passed or not, it waits for a check-in, a no-show
 * or a cancel.
 */
function liveBookingOf(contactId: SQL | AnyPgColumn): SQL {
  const statuses = sql.join(
    APPOINTMENT_MOVABLE_STATUS_VALUES.map((status) => sql`${status}`),
    sql`, `,
  );
  return sql`exists (select 1 from ${appointments}
    where ${appointments.contact_id} = ${contactId}
      and ${appointments.deleted_at} is null
      and ${appointments.status} in (${statuses}))`;
}

/** One column of the lead's contact (a correlated read of its primary key). */
function contactColumn(column: SQL): SQL {
  return sql`(select ${column} from ${contacts} where ${contacts.id} = ${leads.contact_id})`;
}

/** The internal id of a membership of the organization by public id (none = no row matches). */
function membershipIdOf(publicId: string, organizationId: number): SQL {
  return sql`(select ${memberships.id} from ${memberships} where ${memberships.public_id} = ${publicId} and ${memberships.organization_id} = ${organizationId})`;
}

/**
 * Persistence for `app.leads` (launch ROUTE #131, routes-final 5) — the shared app record reads and
 * writes on its table, plus what a lead reads of its contact and patient file.
 *
 * @remarks
 * - **Algorithm:** `q` reaches the contact (L7): its trigram-indexed search text (names, email,
 *   Instagram, every number, `c-<number>`) or contact number, and the lead number (`#2371`) — the
 *   validator reads which. Sorts: `created_at` (newest first), `name` (the contact's first, then
 *   last name), `status` (then newest first), and `source`, `follow_up_at`, `last_activity_at` (the
 *   contact's) — on a value that can be empty, those rows come last in either order
 *   ({@link nullsLastSortKeys}). Derived filters: `search`, `interests` (`&&`, the GIN index),
 *   `team_membership_id` (owner or involved), `is_awaiting_reply` (the contact's), `ownership`
 *   (`open` · `held` · `releasing_today` — the hold ends before the organization's tomorrow),
 *   `age` (the contact's age, AG4).
 * - **Failure modes:** a unique violation propagates (the service maps it — `lead_open_exists`).
 */
export class LeadsRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: leads,
      entity: 'lead',
      searchColumns: [],
      sortColumns: { created_at: 'created_at' },
      sortKeys: {
        created_at: { keys: [{ value: 'created_at' }], defaultOrder: 'desc' },
        name: {
          keys: [
            { value: () => contactColumn(sql`${contacts.first_name}`), sqlType: 'text' },
            {
              value: () => contactColumn(sql`coalesce(${contacts.last_name}, '')`),
              sqlType: 'text',
            },
          ],
          defaultOrder: 'asc',
        },
        status: {
          keys: [{ value: 'status' }, { value: 'created_at', reversed: true }],
          defaultOrder: 'asc',
        },
        source: {
          keys: nullsLastSortKeys({
            value: () => sql`${leads.source}`,
            sqlType: 'text',
            empty: sql`''`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
        follow_up_at: {
          keys: nullsLastSortKeys({
            value: () => sql`${leads.follow_up_at}`,
            sqlType: 'timestamptz',
            empty: sql`'-infinity'::timestamptz`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
        last_activity_at: {
          keys: nullsLastSortKeys({
            value: () => contactColumn(sql`${contacts.last_activity_at}`),
            sqlType: 'timestamptz',
            empty: sql`'-infinity'::timestamptz`,
            defaultOrder: 'desc',
          }),
          defaultOrder: 'desc',
        },
      },
      derivedFilters: {
        age: (value, organizationId) =>
          contactLinkedAgeCondition({
            range: value as ContactAgeRange,
            contactIdColumn: leads.contact_id,
            organizationId,
          }),
        search: (value, organizationId) =>
          contactLinkedSearchCondition({
            search: value as ContactLinkedSearch,
            contactIdColumn: leads.contact_id,
            recordNumberColumn: leads.lead_number,
            organizationId,
          }),
        interests: (value) =>
          sql`${leads.interests} && array[${sql.join(
            (value as string[]).map((interest) => sql`${interest}`),
            sql`, `,
          )}]::text[]`,
        team_membership_id: (value, organizationId) => {
          const membershipId = membershipIdOf(String(value), organizationId);
          return sql`(${leads.owner_membership_id} = ${membershipId} or exists (select 1 from ${lead_involved_memberships} where ${lead_involved_memberships.lead_id} = ${leads.id} and ${lead_involved_memberships.membership_id} = ${membershipId}))`;
        },
        is_awaiting_reply: (value) => {
          const awaiting = sql`exists (select 1 from ${contacts} where ${contacts.id} = ${leads.contact_id} and ${contacts.last_received_at} is not null and (${contacts.last_sent_at} is null or ${contacts.last_received_at} > ${contacts.last_sent_at}))`;
          return value === true ? awaiting : sql`not ${awaiting}`;
        },
        ownership: (value, organizationId) => {
          const held = sql`(${leads.held_until} is not null and ${leads.held_until} > now())`;
          if (value === LEAD_OWNERSHIP.OPEN) return sql`not ${held}`;
          if (value === LEAD_OWNERSHIP.HELD) return held;
          const timezone = sql`(select ${organizations.timezone} from ${organizations} where ${organizations.id} = ${organizationId})`;
          const tomorrow = sql`((date_trunc('day', now() at time zone ${timezone}) + interval '1 day') at time zone ${timezone})`;
          return sql`(${held} and ${leads.held_until} < ${tomorrow})`;
        },
      },
      defaultSort: 'created_at',
      defaultOrder: 'desc',
    });
  }

  /** The contact's live open lead other than `exceptLeadId` (L6) — its public id and number, or null. */
  async findOpenLeadOfContact(options: {
    contactId: number;
    exceptLeadId?: number | undefined;
  }): Promise<{ id: number; public_id: string; lead_number: number } | null> {
    const rows = await getRequestDatabase()
      .select({ id: leads.id, public_id: leads.public_id, lead_number: leads.lead_number })
      .from(leads)
      .where(
        and(
          eq(leads.contact_id, options.contactId),
          isNull(leads.deleted_at),
          isOpenStatus,
          options.exceptLeadId === undefined ? undefined : ne(leads.id, options.exceptLeadId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  /**
   * The live open lead of each contact (L6 — at most one), by the contacts' public ids — a
   * contact's `open_lead_id` / `open_lead_status` and its preview's `open_lead`.
   */
  async findOpenLeadsOfContacts(
    contactPublicIds: readonly string[],
    organizationId: number,
    branchIds: readonly number[] | null = null,
  ): Promise<Map<string, { id: string; status: string; owner_membership_id: string | null }>> {
    if (contactPublicIds.length === 0) return new Map();
    const rows = await getRequestDatabase()
      .select({
        contact_public_id: contacts.public_id,
        id: leads.public_id,
        status: leads.status,
        owner_membership_id: memberships.public_id,
      })
      .from(leads)
      .innerJoin(contacts, eq(contacts.id, leads.contact_id))
      .leftJoin(memberships, eq(memberships.id, leads.owner_membership_id))
      .where(
        and(
          eq(leads.organization_id, organizationId),
          inArray(contacts.public_id, [...contactPublicIds]),
          isNull(leads.deleted_at),
          isOpenStatus,
          inVisibleBranches({ column: leads.branch_id, branchIds }),
        ),
      );
    return new Map(rows.map(({ contact_public_id, ...lead }) => [contact_public_id, lead]));
  }

  /** Whether any live lead points at the contact (CT7 — the contact cannot be removed). */
  async hasLiveLeadForContact(contactId: number): Promise<boolean> {
    const rows = await getRequestDatabase()
      .select({ id: leads.id })
      .from(leads)
      .where(and(eq(leads.contact_id, contactId), isNull(leads.deleted_at)))
      .limit(1);
    return rows.length > 0;
  }

  /** Adds members to a lead's involved set (a member already in it stays once). */
  async addInvolvedMemberships(options: {
    organizationId: number;
    leadId: number;
    membershipIds: readonly number[];
    userId: number | null;
  }): Promise<void> {
    if (options.membershipIds.length === 0) return;
    await getRequestDatabase()
      .insert(lead_involved_memberships)
      .values(
        options.membershipIds.map((membershipId) => ({
          lead_id: options.leadId,
          membership_id: membershipId,
          organization_id: options.organizationId,
          created_by_user_id: options.userId,
        })),
      )
      .onConflictDoNothing();
  }

  /**
   * WC-16 (D79): a member who worked the contact — sent a message, logged a call, wrote a note,
   * booked a visit — joins the involved members of the contact's open lead, unless they own it or
   * the lead already has its ten (L2). The lead is locked (`FOR UPDATE`) for the count, as the
   * add-one route locks it, so the two never pass ten together ({@link involveWithinCap}); a real
   * join bumps `updated_at` (LT6), so a whole-list save read before it is a stale 409 and never
   * drops the member.
   */
  async involveInOpenLead(options: {
    organizationId: number;
    contactId: number;
    membershipId: number;
    userId: number | null;
  }): Promise<void> {
    const open = await getRequestDatabase()
      .select({ id: leads.id, owner_membership_id: leads.owner_membership_id })
      .from(leads)
      .where(
        and(
          eq(leads.organization_id, options.organizationId),
          eq(leads.contact_id, options.contactId),
          isNull(leads.deleted_at),
          inArray(leads.status, [...LEAD_OPEN_STATUS_VALUES]),
        ),
      )
      .limit(1)
      .for('update');
    const lead = open[0];
    if (!lead || lead.owner_membership_id === options.membershipId) return;
    const joined = await this.involveWithinCap({
      organizationId: options.organizationId,
      leadId: lead.id,
      membershipId: options.membershipId,
      userId: options.userId,
    });
    if (joined === 'added') await this.touch({ leadId: lead.id, userId: options.userId });
  }

  /**
   * Adds one member to a lead's involved set while it has room — the one count behind every add:
   * the add-one route, WC-16, and the owner a claim, a `PATCH`, a release or a leave replaces (L2,
   * L9). The caller holds the lead row locked (`FOR UPDATE`), so two adds never pass ten together.
   * Answers `added`, `present` (already there — nothing written) or `full` (ten already — nothing
   * written).
   */
  async involveWithinCap(options: {
    organizationId: number;
    leadId: number;
    membershipId: number;
    userId: number | null;
  }): Promise<'added' | 'present' | 'full'> {
    const involved = await this.listInvolvedMembershipIds(options.leadId);
    if (involved.includes(options.membershipId)) return 'present';
    if (involved.length >= LEAD_INVOLVED_MEMBERSHIPS_MAX) return 'full';
    await this.addInvolvedMemberships({
      organizationId: options.organizationId,
      leadId: options.leadId,
      membershipIds: [options.membershipId],
      userId: options.userId,
    });
    return 'added';
  }

  /** Marks a lead changed now, by `userId` — a change of its team is a change of the lead (LT6). */
  async touch(options: { leadId: number; userId: number | null }): Promise<void> {
    await getRequestDatabase()
      .update(leads)
      .set({
        updated_at: databaseUpdatedAtTimestamp(leads.created_at),
        updated_by_user_id: options.userId,
      })
      .where(eq(leads.id, options.leadId));
  }

  /**
   * A membership of the organization by public id, removed ones included (a member who left stays
   * involved and can still be taken off): its id, status and whether it ended — or null.
   */
  async findTeamMembership(options: {
    publicId: string;
    organizationId: number;
  }): Promise<{ id: number; status: string; isRemoved: boolean } | null> {
    const rows = await getRequestDatabase()
      .select({
        id: memberships.id,
        status: memberships.status,
        deleted_at: memberships.deleted_at,
      })
      .from(memberships)
      .where(
        and(
          eq(memberships.public_id, options.publicId),
          eq(memberships.organization_id, options.organizationId),
        ),
      )
      .limit(1);
    const row = rows[0];
    return row ? { id: row.id, status: row.status, isRemoved: row.deleted_at !== null } : null;
  }

  /** A membership's public id and display name — what a refusal names a lead's holder by (LT19). */
  async findMemberSummary(options: {
    membershipId: number;
    organizationId: number;
  }): Promise<{ public_id: string; display_name: string } | null> {
    const rows = await getRequestDatabase()
      .select({ public_id: memberships.public_id, display_name: memberships.display_name })
      .from(memberships)
      .where(
        and(
          eq(memberships.id, options.membershipId),
          eq(memberships.organization_id, options.organizationId),
        ),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  /** The internal membership ids involved in a lead. */
  async listInvolvedMembershipIds(leadId: number): Promise<number[]> {
    const rows = await getRequestDatabase()
      .select({ membership_id: lead_involved_memberships.membership_id })
      .from(lead_involved_memberships)
      .where(eq(lead_involved_memberships.lead_id, leadId));
    return rows.map((row) => row.membership_id);
  }

  /** Removes one member from a lead's involved set (the new owner is not also involved). */
  async removeInvolvedMembership(options: { leadId: number; membershipId: number }): Promise<void> {
    await getRequestDatabase()
      .delete(lead_involved_memberships)
      .where(
        and(
          eq(lead_involved_memberships.lead_id, options.leadId),
          eq(lead_involved_memberships.membership_id, options.membershipId),
        ),
      );
  }

  /**
   * The leave step's lead part (K4): every lead an ended membership owns returns to the pool — no
   * owner, no hold — and the member stays on it as involved (they worked it, L9) while it has room:
   * a lead with its ten already keeps its ten (L2), and the leave never fails for it.
   *
   * @remarks
   * - **Algorithm:** the `UPDATE` holds each released lead's row until the leave commits — the lock
   *   every add takes before it counts ({@link involveWithinCap}) — so the count here is exact.
   */
  async releaseForMembership(options: {
    organization_id: number;
    membership_id: number;
  }): Promise<void> {
    const owned = await getRequestDatabase()
      .update(leads)
      .set({ owner_membership_id: null, held_until: null })
      .where(
        and(
          eq(leads.organization_id, options.organization_id),
          eq(leads.owner_membership_id, options.membership_id),
        ),
      )
      .returning({ id: leads.id });
    if (owned.length === 0) return;
    const leadIds = sql.join(
      owned.map(({ id }) => sql`${id}`),
      sql`, `,
    );
    await getRequestDatabase().execute(
      sql`insert into ${lead_involved_memberships} (lead_id, membership_id, organization_id)
        select released.id, ${options.membership_id}, ${options.organization_id}
        from ${leads} as released
        where released.id in (${leadIds})
          and (select count(*) from ${lead_involved_memberships} as involved
               where involved.lead_id = released.id) < ${LEAD_INVOLVED_MEMBERSHIPS_MAX}
        on conflict do nothing`,
    );
  }

  /**
   * `claim` (D40, L9) in one guarded statement: the member owns the lead and holds it until
   * `heldUntil` — only while it is live, open, and nobody else holds it (no owner, the caller
   * already, or a hold that has run out). Two members claiming at once cannot both win; the one the
   * guard refuses gets null.
   */
  async claim(options: {
    leadId: number;
    membershipId: number;
    heldUntil: Date;
    userId: number | null;
  }): Promise<Record<string, unknown> | null> {
    const rows = await getRequestDatabase()
      .update(leads)
      .set({
        owner_membership_id: options.membershipId,
        held_until: options.heldUntil,
        updated_at: databaseUpdatedAtTimestamp(leads.created_at),
        updated_by_user_id: options.userId,
      })
      .where(
        and(
          eq(leads.id, options.leadId),
          isNull(leads.deleted_at),
          isOpenStatus,
          sql`(${leads.owner_membership_id} is null or ${leads.owner_membership_id} = ${options.membershipId} or ${leads.held_until} is null or ${leads.held_until} <= now())`,
        ),
      )
      .returning();
    return rows[0] ?? null;
  }

  /**
   * The automatic move of a sent line (4, 5.10): the contact's open lead goes from `new` to
   * `contacted` — any other status stays.
   */
  async markContacted(contactId: number): Promise<void> {
    await getRequestDatabase()
      .update(leads)
      .set({ status: 'contacted', updated_at: databaseUpdatedAtTimestamp(leads.created_at) })
      .where(
        and(eq(leads.contact_id, contactId), eq(leads.status, 'new'), isNull(leads.deleted_at)),
      );
  }

  /**
   * Check-in's move (L8, A14): the contact's open lead goes to `clinic_visited`, its last status,
   * closed now (LF4) — returns its id, or null when the contact has no open lead.
   */
  async markVisited(options: { contactId: number; userId: number | null }): Promise<number | null> {
    const rows = await getRequestDatabase()
      .update(leads)
      .set({
        status: LEAD_STATUS.CLINIC_VISITED,
        closed_at: sql`now()`,
        updated_at: databaseUpdatedAtTimestamp(leads.created_at),
        updated_by_user_id: options.userId,
      })
      .where(and(eq(leads.contact_id, options.contactId), isNull(leads.deleted_at), isOpenStatus))
      .returning({ id: leads.id });
    return rows[0]?.id ?? null;
  }

  /**
   * The check-in's win-back (K-WB, LF6, D2): with no open lead, the contact's **latest** live lead —
   * when it closed as `lost` or `not_interested` within the last {@link LEAD_WIN_BACK_DAYS} days —
   * moves to `clinic_visited`, closed now. One guarded statement; returns its id, or null when
   * nothing is won back (an open lead, an `invalid` or older latest lead, or none).
   */
  async winBack(options: { contactId: number; userId: number | null }): Promise<number | null> {
    const latest = sql`(select latest.id from ${leads} as latest
      where latest.contact_id = ${options.contactId} and latest.deleted_at is null
      order by latest.created_at desc, latest.id desc limit 1)`;
    const hasOpenLead = sql`exists (select 1 from ${leads} as open_lead
      where open_lead.contact_id = ${options.contactId} and open_lead.deleted_at is null
        and open_lead.status in (${sql.join(
          LEAD_OPEN_STATUS_VALUES.map((status) => sql`${status}`),
          sql`, `,
        )}))`;
    const rows = await getRequestDatabase()
      .update(leads)
      .set({
        status: LEAD_STATUS.CLINIC_VISITED,
        closed_at: sql`now()`,
        updated_at: databaseUpdatedAtTimestamp(leads.created_at),
        updated_by_user_id: options.userId,
      })
      .where(
        and(
          eq(leads.id, latest),
          inArray(leads.status, [...LEAD_WIN_BACK_STATUS_VALUES]),
          sql`${leads.closed_at} >= now() - make_interval(days => ${LEAD_WIN_BACK_DAYS})`,
          sql`not ${hasOpenLead}`,
        ),
      )
      .returning({ id: leads.id });
    return rows[0]?.id ?? null;
  }

  /** Whether the contact has a booking still to happen — a live scheduled or confirmed one (L11). */
  async hasLiveBooking(contactId: number): Promise<boolean> {
    const rows = await getRequestDatabase()
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.id, contactId), liveBookingOf(contacts.id)))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * The bookings' move (L11): the contact's open lead follows the person's bookings — a live
   * scheduled or confirmed appointment puts it in `appointment_scheduled`; with none left, a lead
   * there goes back to `follow_up`, its follow-up date now, so the follow-up task opens again. A
   * lead already where it belongs is not written. Returns the moved lead, or null.
   */
  async followBookings(options: {
    contactId: number;
    userId: number | null;
  }): Promise<Record<string, unknown> | null> {
    const scheduled = sql`${leads.status} = ${LEAD_STATUS.APPOINTMENT_SCHEDULED}`;
    const booked = liveBookingOf(leads.contact_id);
    const rows = await getRequestDatabase()
      .update(leads)
      .set({
        status: sql`case when ${booked} then ${LEAD_STATUS.APPOINTMENT_SCHEDULED} else ${LEAD_STATUS.FOLLOW_UP} end`,
        follow_up_at: sql`case when ${booked} then ${leads.follow_up_at} else now() end`,
        updated_at: databaseUpdatedAtTimestamp(leads.created_at),
        updated_by_user_id: options.userId,
      })
      .where(
        and(
          eq(leads.contact_id, options.contactId),
          isNull(leads.deleted_at),
          isOpenStatus,
          sql`(${scheduled}) is distinct from (${booked})`,
        ),
      )
      .returning();
    return rows[0] ?? null;
  }

  /** The first interest of the contact's open lead — a message's `<interest>` (M9) — or null. */
  async findOpenLeadInterest(contactId: number): Promise<string | null> {
    const rows = await getRequestDatabase()
      .select({ interest: sql<string | null>`${leads.interests}[1]` })
      .from(leads)
      .where(and(eq(leads.contact_id, contactId), isNull(leads.deleted_at), isOpenStatus))
      .limit(1);
    return rows[0]?.interest ?? null;
  }
}
