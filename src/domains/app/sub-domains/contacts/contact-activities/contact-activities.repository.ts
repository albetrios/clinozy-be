import { and, eq, gt, inArray, sql, type SQL } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import { BaseRecordRepository, columnOf } from '@/domains/app/base-record.repository.js';
import { appointments } from '@/domains/app/sub-domains/appointments/appointments.schema.js';
import { contact_activities } from './contact-activities.schema.js';
import {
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
}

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
}
