import { and, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import { BaseRecordRepository, columnOf } from '@/domains/app/base-record.repository.js';
import { appointments } from '@/domains/app/sub-domains/appointments/appointments.schema.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { contact_activities } from './contact-activities.schema.js';
import {
  CONTACT_ACTIVITY_BODY_MAX,
  CONTACT_ACTIVITY_BOOKING_AUTOMATION_KINDS,
  CONTACT_ACTIVITY_CLINICAL_LINKS,
  CONTACT_ACTIVITY_GROUP,
  CONTACT_ACTIVITY_MONEY_LINKS,
  CONTACT_ACTIVITY_TASK_LINK,
  CONTACT_ACTIVITY_TYPE,
  type ContactActivityLinkColumn,
} from './contact-activities.constants.js';

/** `coalesce(<links>) IS NOT NULL` — the entry carries one of these links. */
function linkedTo(columns: readonly ContactActivityLinkColumn[]): SQL {
  return sql`coalesce(${sql.join(
    columns.map((column) => sql`${columnOf(contact_activities, column)}`),
    sql`, `,
  )}) IS NOT NULL`;
}

/**
 * An entry's group (M10, D63) as SQL: a message, call or note is `messages`; a system entry goes
 * by its link — `clinical`, `money`, `tasks`, or `messages` when it has none.
 */
const GROUP_EXPRESSION = sql`(case
  when ${contact_activities.type} <> ${CONTACT_ACTIVITY_TYPE.SYSTEM} then ${CONTACT_ACTIVITY_GROUP.MESSAGES}
  when ${linkedTo(CONTACT_ACTIVITY_CLINICAL_LINKS)} then ${CONTACT_ACTIVITY_GROUP.CLINICAL}
  when ${linkedTo(CONTACT_ACTIVITY_MONEY_LINKS)} then ${CONTACT_ACTIVITY_GROUP.MONEY}
  when ${linkedTo([CONTACT_ACTIVITY_TASK_LINK])} then ${CONTACT_ACTIVITY_GROUP.TASKS}
  else ${CONTACT_ACTIVITY_GROUP.MESSAGES}
end)`;

/** The visit a booking message is about, as a resend reads it (bug 104). */
export interface ContactActivityBookingState {
  /** The visit's status today (`scheduled`, `confirmed`, `cancelled`, `no_show`, …). */
  status: string;
  /**
   * Where the visit's messages stand (`not_sent` once a move, reinstate or restore started them
   * over — no message speaks for the visit until the rules run writes a new one).
   */
  reminder_status: string;
  /** Set when the visit was removed. */
  deleted_at: Date | null;
  /** Whether the visit's start (its date and time, in the organization's time zone) is still ahead. */
  starts_in_future: boolean;
}

/** What decides whether a failed message may be queued again (bug 104) — one entry's facts. */
export interface ContactActivityResendFacts {
  failure_reason: string | null;
  automation_kind: string | null;
  appointment_id: number | null;
  /** The linked visit; `null` when the entry links none, or none the organization has. */
  visit: ContactActivityBookingState | null;
  /** Whether a booking message of the same visit was written after this one. */
  replaced: boolean;
}

/** The visit's start — its date and time in its organization's time zone — still ahead of `now()`. */
const VISIT_STARTS_IN_FUTURE = sql<boolean>`(((${appointments.appointment_date} + ${appointments.start_time}) at time zone (select ${organizations.timezone} from ${organizations} where ${organizations.id} = ${appointments.organization_id})) > now())`;

/**
 * Persistence for `app.contact_activities` (launch ROUTE #130, routes-final 4.C) — the shared app
 * record reads and writes on an append-only table (no `deleted_at`): a contact's stream, oldest
 * first by default, `q` on the text, the derived `group` filter (several — any of).
 */
export class ContactActivitiesRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: contact_activities,
      entity: 'contactActivity',
      searchColumns: ['body'],
      sortColumns: { created_at: 'created_at' },
      sortKeys: {
        occurred_at: { keys: [{ value: 'occurred_at' }], defaultOrder: 'asc' },
        created_at: { keys: [{ value: 'created_at' }], defaultOrder: 'asc' },
      },
      derivedFilters: {
        group: (value) =>
          sql`${GROUP_EXPRESSION} in (${sql.join(
            (value as string[]).map((group) => sql`${group}`),
            sql`, `,
          )})`,
      },
      defaultSort: 'occurred_at',
      defaultOrder: 'asc',
    });
  }

  /**
   * A photo moved into or out of the private album (P23, M10): its entries follow, so they show
   * only to the album's holders while it is private.
   */
  async setPrivatePhoto(options: { patientImageId: number; isPrivate: boolean }): Promise<void> {
    await getRequestDatabase()
      .update(contact_activities)
      .set({ is_private_photo: options.isPrivate })
      .where(eq(contact_activities.patient_image_id, options.patientImageId));
  }

  /**
   * Writes one `system` entry on a contact's timeline (M10), linked to the record it is about
   * (`link`: one record link column and its id) — the one insert every sub-domain's timeline line
   * goes through (a patient-file event, a task done). The body is cut to
   * {@link CONTACT_ACTIVITY_BODY_MAX}; `isPrivatePhoto` hides it with a private photo (P23).
   */
  async insertSystemEntry(options: {
    organizationId: number;
    contactId: number;
    body: string;
    link: Partial<Record<ContactActivityLinkColumn, number>>;
    isPrivatePhoto?: boolean;
    userId: number | null;
  }): Promise<void> {
    await this.insert({
      organization_id: options.organizationId,
      contact_id: options.contactId,
      type: CONTACT_ACTIVITY_TYPE.SYSTEM,
      body: options.body.slice(0, CONTACT_ACTIVITY_BODY_MAX),
      ...options.link,
      is_private_photo: options.isPrivatePhoto ?? false,
      created_by_user_id: options.userId,
      updated_by_user_id: options.userId,
    });
  }

  /**
   * The visit a booking message is about, read with a share lock (bug 104): a cancel, no-show,
   * move, reinstate, restore or delete of the visit waits for the resend's transaction, and the
   * resend waits for one already saving — so the stop that follows a cancel always sees the message
   * the resend queued. `null` when the organization has no such visit row.
   */
  async findBookingStateForResend(options: {
    organizationId: number;
    appointmentId: number;
  }): Promise<ContactActivityBookingState | null> {
    const rows = await getRequestDatabase()
      .select({
        status: appointments.status,
        reminder_status: appointments.reminder_status,
        deleted_at: appointments.deleted_at,
        starts_in_future: VISIT_STARTS_IN_FUTURE,
      })
      .from(appointments)
      .where(
        and(
          eq(appointments.id, options.appointmentId),
          eq(appointments.organization_id, options.organizationId),
        ),
      )
      .limit(1)
      .for('share');
    return rows[0] ?? null;
  }

  /**
   * Whether the visit has a booking message written after this one (bug 104) — the old one speaks
   * for a slot or a step the visit has left. Run after {@link findBookingStateForResend} as its own
   * statement, so it sees what a write that held the visit's row committed.
   */
  async hasNewerBookingMessage(options: {
    appointmentId: number;
    contactActivityId: number;
  }): Promise<boolean> {
    const rows = await getRequestDatabase()
      .select({ id: contact_activities.id })
      .from(contact_activities)
      .where(
        and(
          eq(contact_activities.appointment_id, options.appointmentId),
          inArray(contact_activities.automation_kind, [
            ...CONTACT_ACTIVITY_BOOKING_AUTOMATION_KINDS,
          ]),
          gt(contact_activities.id, options.contactActivityId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * The resend facts of a page's failed entries (bug 104, `can_resend`), by public id — one read,
   * no locks: advisory only, the resend itself decides under its locks.
   */
  async findResendFacts(options: {
    organizationId: number;
    publicIds: readonly string[];
  }): Promise<Map<string, ContactActivityResendFacts>> {
    const facts = new Map<string, ContactActivityResendFacts>();
    if (options.publicIds.length === 0) return facts;
    const rows = await getRequestDatabase()
      .select({
        public_id: contact_activities.public_id,
        failure_reason: contact_activities.failure_reason,
        automation_kind: contact_activities.automation_kind,
        appointment_id: contact_activities.appointment_id,
        status: appointments.status,
        reminder_status: appointments.reminder_status,
        deleted_at: appointments.deleted_at,
        starts_in_future: VISIT_STARTS_IN_FUTURE,
        // The inner table is aliased, so the bare `contact_activities` columns are the outer row's
        replaced: sql<boolean>`exists (select 1 from ${contact_activities} as newer_activity
          where newer_activity.appointment_id = ${contact_activities.appointment_id}
            and newer_activity.automation_kind in (${sql.join(
              CONTACT_ACTIVITY_BOOKING_AUTOMATION_KINDS.map((kind) => sql`${kind}`),
              sql`, `,
            )})
            and newer_activity.id > ${contact_activities.id})`,
      })
      .from(contact_activities)
      .leftJoin(
        appointments,
        and(
          eq(appointments.id, contact_activities.appointment_id),
          eq(appointments.organization_id, options.organizationId),
        ),
      )
      .where(
        and(
          eq(contact_activities.organization_id, options.organizationId),
          inArray(contact_activities.public_id, [...options.publicIds]),
        ),
      );
    for (const row of rows) {
      facts.set(row.public_id, {
        failure_reason: row.failure_reason,
        automation_kind: row.automation_kind,
        appointment_id: row.appointment_id,
        visit:
          row.status === null || row.reminder_status === null
            ? null
            : {
                status: row.status,
                reminder_status: row.reminder_status,
                deleted_at: row.deleted_at,
                starts_in_future: row.starts_in_future === true,
              },
        replaced: row.replaced === true,
      });
    }
    return facts;
  }
}
