import { and, asc, eq, gt, inArray, isNull, lte, type SQL, sql } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import { assertWorkerDatabaseContext } from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  acquireResourceQuotaLock,
  RESOURCE_QUOTA_LOCK_NAMESPACE,
} from '@/infrastructure/database/resource-quota-lock.util.js';
import type { WorkerDatabaseHandle } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { MEMBERSHIP_STATUS } from '@/domains/tenancy/sub-domains/membership/membership.constants.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { organization_settings } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.schema.js';
import { contacts } from '@/domains/app/sub-domains/contacts/contacts.schema.js';
import { contact_activities } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.schema.js';
import type { ContactActivityAutomationKind } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.constants.js';
import { leads } from '@/domains/app/sub-domains/leads/leads.schema.js';
import { appointments } from '@/domains/app/sub-domains/appointments/appointments.schema.js';
import { patients } from '@/domains/app/sub-domains/patients/patients.schema.js';
import { LEAD_OPEN_STATUS_VALUES } from '@/domains/app/sub-domains/leads/leads.constants.js';
import { invoices } from '@/domains/app/sub-domains/billing/invoices/invoices.schema.js';
import {
  ORGANIZATION_SETTINGS_DEFAULT_REMINDER_HOUR,
  ORGANIZATION_SETTINGS_DEFAULT_RETARGET_AFTER_DAYS,
} from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.constants.js';
import { databaseUpdatedAtTimestamp } from '@/shared/utils/infrastructure/database-timestamp.util.js';
import { task_rule_settings } from './task-rule-settings/task-rule-settings.schema.js';
import {
  TASK_DONE_BY_CLINOZY,
  TASK_KIND,
  TASK_OUTCOME,
  TASK_STATUS,
  type TaskRule,
} from './tasks.constants.js';
import {
  CALL_BACK_NEEDED_AGAIN,
  CALL_BACK_REOPENED,
  nothingBooked,
  ruleStillHolds,
  taskLinkColumn,
  TASK_SOURCE_KEY_PREFIX,
  type TaskRuleScope,
  type TaskRuleSource,
} from './task-rule-conditions.repository.js';
import { tasks } from './tasks.schema.js';
import { type TaskRelease, TasksRepository } from './tasks.repository.js';
import {
  TASK_RULES_SWEEP_BATCH,
  TASK_RULES_TASKS_PER_RULE,
} from './workers/task-rules.constants.js';

/** A rule's switches for an organization (TK10) — no row: on, by hand. */
export interface TaskRuleSwitch {
  isOn: boolean;
  isAutomatic: boolean;
}

/** The organization a rules run is for — its clock, and what its messages need (D74, D78). */
export interface TaskRulesOrganization {
  id: number;
  timeZone: string;
  /** The clinic's hour for the day-before reminder (D34). */
  reminderHour: number;
  /** The days without a visit after which a patient gets a re-target lead (D35). */
  retargetAfterDays: number;
}

/** A patient whose last visit was long enough ago for a re-target lead (D35, WC-17). */
export interface LapsedPatient {
  contactId: number;
  /** The branch of their last visit — the lead's. */
  branchId: number | null;
}

/** A record a message the app sends points at (M5). */
export type ClinozyMessageLink =
  | { appointment_id: number }
  | { invoice_id: number }
  | { payment_id: number }
  | Record<string, never>;

/** An open task "Let the app handle" takes (TK10), with what its message says. */
export interface ClinozyStepTask {
  taskId: number;
  rule: TaskRule;
  contactId: number | null;
  firstName: string | null;
  branchId: number | null;
  appointmentId: number | null;
  invoiceId: number | null;
  visitDate: string | null;
  visitTime: string | null;
  /** The booking's date and start as stored — the slot a confirm's text is written for (bug 104). */
  appointmentDate: string | null;
  startTime: string | null;
  /** The booking's messages so far (`confirm` — D78: the confirm step sends only when none went). */
  reminderStatus: string | null;
  invoiceNumber: string | null;
  dueAmount: string | null;
}

/** A candidate row of a rule's SELECT (bigint and timestamp columns come back as text or Date). */
type CandidateRow = {
  record_id: string | number;
  contact_id: string | number | null;
  branch_id: string | number | null;
  owner_membership_id: string | number | null;
  due_at: string | Date;
  title: string;
  why: string | null;
};

/** A nullable id column read through `execute`. */
function idOrNull(value: string | number | null): number | null {
  return value === null ? null : Number(value);
}

/**
 * The sweep's read (TK4): the active team organizations after `afterId`, in id order, one batch —
 * the sweep pages through all of them every five minutes.
 *
 * @remarks
 * - **Algorithm:** one keyset read of `tenancy.organizations` under the global retention cleanup
 *   context.
 * - **Failure modes:** `WorkerDatabaseContextError` outside that context.
 */
export async function findOrganizationsForTaskRules(
  databaseHandle: WorkerDatabaseHandle,
  afterId: number,
): Promise<{ id: number; publicId: string }[]> {
  assertWorkerDatabaseContext(['global_retention_cleanup']);
  return databaseHandle
    .select({ id: organizations.id, publicId: organizations.public_id })
    .from(organizations)
    .where(
      and(
        gt(organizations.id, afterId),
        eq(organizations.type, 'TEAM'),
        eq(organizations.status, 'ACTIVE'),
        isNull(organizations.deleted_at),
        isNull(organizations.deletion_started_at),
      ),
    )
    .orderBy(asc(organizations.id))
    .limit(TASK_RULES_SWEEP_BATCH);
}

/**
 * The task rules job's reads and writes (TK4, TK10) on an explicit handle pinned to one
 * organization's context.
 *
 * @remarks
 * - **Algorithm:** every rule is SQL ({@link TaskRuleSource}): its open tasks whose record no
 *   longer qualifies close as done by the app; its records that qualify and have no open task — nor
 *   one a person resolved since the condition began — get one (at most a batch per rule per run;
 *   the unique open-task index keeps it one per rule per record under a race).
 */
export class TaskRulesRepository {
  constructor(private readonly databaseHandle: WorkerDatabaseHandle) {}

  /** The tasks this run handed back to a queue, for one notice per member at its end. */
  private readonly releases: TaskRelease[] = [];

  /** The releases this run made so far ({@link releaseUnworkable}, the call-backs opened again). */
  takeReleases(): TaskRelease[] {
    return this.releases.splice(0);
  }

  /**
   * Iteration 21 (QA #171): holds the organization's ACTIVE, live member rows `FOR SHARE`, in id
   * order, for the run — before it takes any task. Those are the only members the run can pick as
   * owners ({@link taskMember} asks for an active, not soft-deleted member), so every owner it picks
   * is judged on rows no access change can move until the run commits: a change already under way
   * is waited for (and its result read), a later one waits for the run and then sweeps the tasks it
   * opened. Taken first, so the run waits holding nothing a change could need.
   *
   * @remarks
   * - **Why not every row:** an ended, paused or soft-deleted member is never picked, and holding
   *   them would only hold up their restore or resume for the whole run.
   * - **Notes:** a member who turns active while the run goes on is not held; if the run picks them
   *   and they lose access again before it commits, the next run (about 5 minutes) hands the task on.
   */
  async holdMembers(organizationId: number): Promise<void> {
    await this.databaseHandle
      .select({ id: memberships.id })
      .from(memberships)
      .where(
        and(
          eq(memberships.organization_id, organizationId),
          eq(memberships.status, MEMBERSHIP_STATUS.ACTIVE),
          isNull(memberships.deleted_at),
        ),
      )
      .orderBy(asc(memberships.id))
      .for('share');
  }

  /** The organization's internal id, time zone, reminder hour and re-target days. */
  async findOrganization(organizationPublicId: string): Promise<TaskRulesOrganization | null> {
    const rows = await this.databaseHandle
      .select({
        id: organizations.id,
        timeZone: organizations.timezone,
        reminderHour: organization_settings.reminder_hour,
        retargetAfterDays: organization_settings.retarget_after_days,
      })
      .from(organizations)
      .leftJoin(organization_settings, eq(organization_settings.organization_id, organizations.id))
      .where(eq(organizations.public_id, organizationPublicId))
      .limit(1);
    const row = rows[0];
    return row
      ? {
          id: row.id,
          timeZone: row.timeZone ?? 'UTC',
          reminderHour: row.reminderHour ?? ORGANIZATION_SETTINGS_DEFAULT_REMINDER_HOUR,
          retargetAfterDays:
            row.retargetAfterDays ?? ORGANIZATION_SETTINGS_DEFAULT_RETARGET_AFTER_DAYS,
        }
      : null;
  }

  /**
   * One run of an organization's rules at a time (TK10, D78): a transaction-scoped advisory lock in
   * the `TASK_RULES_RUN` space, keyed by the organization. A second run — a retried or stalled job
   * beside a fresh one — waits for the first to commit, then sees its steps taken and its notices
   * queued, so nothing goes out twice. Released at the run's commit or rollback.
   */
  async lockRun(organizationId: number): Promise<void> {
    await acquireResourceQuotaLock({
      namespace: RESOURCE_QUOTA_LOCK_NAMESPACE.TASK_RULES_RUN,
      key: organizationId,
      databaseHandle: this.databaseHandle,
    });
  }

  /** TK7: snoozed tasks whose time has come are open again. */
  async wakeSnoozed(organizationId: number): Promise<number> {
    const rows = await this.databaseHandle
      .update(tasks)
      .set({
        status: TASK_STATUS.OPEN,
        snoozed_until: null,
        snooze_label: null,
        updated_at: databaseUpdatedAtTimestamp(tasks.created_at),
      } as never)
      .where(
        and(
          eq(tasks.organization_id, organizationId),
          eq(tasks.status, TASK_STATUS.SNOOZED),
          lte(tasks.snoozed_until, sql`now()`),
          isNull(tasks.deleted_at),
        ),
      )
      .returning({ id: tasks.id });
    return rows.length;
  }

  /** TK10: the organization's saved switches, by rule. */
  async findRuleSwitches(organizationId: number): Promise<Map<string, TaskRuleSwitch>> {
    const rows = await this.databaseHandle
      .select({
        rule: task_rule_settings.rule_key,
        isOn: task_rule_settings.is_on,
        isAutomatic: task_rule_settings.is_automatic,
      })
      .from(task_rule_settings)
      .where(eq(task_rule_settings.organization_id, organizationId));
    return new Map(rows.map((row) => [row.rule, { isOn: row.isOn, isAutomatic: row.isAutomatic }]));
  }

  /** TK4: closes the rule's open tasks whose record no longer qualifies — done by the app. */
  async closeGoneTasks(options: {
    organizationId: number;
    source: TaskRuleSource;
  }): Promise<number> {
    const rows = await this.databaseHandle
      .update(tasks)
      .set(closedByClinozy({ isHandled: false }))
      .where(
        and(
          eq(tasks.organization_id, options.organizationId),
          eq(tasks.kind, TASK_KIND.RULE),
          eq(tasks.rule_key, options.source.rule),
          inArray(tasks.status, [TASK_STATUS.OPEN, TASK_STATUS.SNOOZED]),
          isNull(tasks.deleted_at),
          sql`not ${ruleStillHolds(options.source)}`,
        ),
      )
      .returning({ id: tasks.id });
    return rows.length;
  }

  /**
   * Iteration 16 TR4 (bug 125): an open or snoozed task of a rule whose words carry money takes the
   * record's words as they are now — "₹300 due", not the ₹1000 it opened with.
   *
   * @remarks
   * - **Algorithm:** one `UPDATE … FROM` over the rule's qualifying records of the organization
   *   that have an open or snoozed task of the rule (so a run reads no other record), matched on
   *   the task's link column; only rows whose `title` or `why` differ (cut to 120 / 280,
   *   as {@link TaskRulesRepository.openTasks} cuts them) are written, so a second run writes none.
   * - **Side effects:** sets `title`, `why` and `updated_at` only — id, owner, queue, snooze, due and
   *   status stay; a finished task keeps its words (its history). A rule without
   *   `wordsFollowRecord` is left alone (answers 0).
   */
  async refreshTaskWords(options: {
    organizationId: number;
    source: TaskRuleSource;
  }): Promise<number> {
    const { organizationId, source } = options;
    if (source.wordsFollowRecord !== true) return 0;
    const title = sql`left(record.title, 120)`;
    const why = sql`left(record.why, 280)`;
    const rows = await this.databaseHandle.execute<{ id: string | number }>(sql`update ${tasks}
      set title = ${title}, why = ${why}, updated_at = ${databaseUpdatedAtTimestamp(tasks.created_at)}
      from (select ${source.recordId} as record_id,
          ${source.columns.title} as title,
          ${source.columns.why} as why
        from ${source.from}
        where ${source.organizationColumn} = ${organizationId} and ${source.qualifies}
          -- Only records with a task to reword: a clinic's other unpaid bills are never read
          and ${source.recordId} in (select ${taskLinkColumn(source)} from ${tasks}
            where ${tasks.organization_id} = ${organizationId}
              and ${tasks.kind} = ${TASK_KIND.RULE}
              and ${tasks.rule_key} = ${source.rule}
              and ${tasks.status} in (${TASK_STATUS.OPEN}, ${TASK_STATUS.SNOOZED})
              and ${tasks.deleted_at} is null)) as record
      where ${tasks.organization_id} = ${organizationId}
        and ${tasks.kind} = ${TASK_KIND.RULE}
        and ${tasks.rule_key} = ${source.rule}
        and ${tasks.status} in (${TASK_STATUS.OPEN}, ${TASK_STATUS.SNOOZED})
        and ${tasks.deleted_at} is null
        and ${taskLinkColumn(source)} = record.record_id
        and record.title is not null
        and (${tasks.title} is distinct from ${title} or ${tasks.why} is distinct from ${why})
      returning ${tasks.id}`);
    return rows.rows.length;
  }

  /**
   * TR4: opens again the call-backs a run closed although their record's delete was undone — and
   * releases an owner who can no longer own one (iteration 21, QA #136).
   */
  private async reopenCallBacks(organizationId: number): Promise<number> {
    const rows = await this.databaseHandle
      .update(tasks)
      .set({
        ...CALL_BACK_REOPENED,
        updated_at: databaseUpdatedAtTimestamp(tasks.created_at),
      } as never)
      .where(and(eq(tasks.organization_id, organizationId), CALL_BACK_NEEDED_AGAIN))
      .returning({ id: tasks.id });
    if (rows.length > 0) {
      this.releases.push(
        ...(await new TasksRepository().releaseUnworkable({
          organizationId,
          taskIds: rows.map((row) => row.id),
        })),
      );
    }
    return rows.length;
  }

  /**
   * Iteration 21 (QA #171): the open tasks still with an owner who cannot own them — left, paused,
   * on roles that see no tasks, or without the task's branch, from before the owner check or a
   * change that did not sweep — go back to a role queue, each with an owner-change row
   * ({@link TasksRepository.releaseUnworkable}, on the run's pinned handle). Answers how many moved;
   * the releases are kept for the run's notice ({@link takeReleases}).
   */
  async releaseUnworkable(organizationId: number): Promise<number> {
    const released = await new TasksRepository().releaseUnworkable({ organizationId });
    this.releases.push(...released);
    return released.reduce((total, release) => total + release.taskCount, 0);
  }

  /**
   * TK4: opens the rule's tasks for the records that qualify now — at most a batch per run; a
   * `call_back`, opened at write time, only again ({@link reopenCallBacks}).
   */
  async openTasks(options: { scope: TaskRuleScope; source: TaskRuleSource }): Promise<number> {
    const { scope, source } = options;
    if (!source.canOpen) return this.reopenCallBacks(scope.organizationId);
    const candidates = (
      await this.databaseHandle.execute<CandidateRow>(candidatesQuery(scope, source))
    ).rows;
    if (candidates.length === 0) return 0;
    const linkColumn = source.link ?? 'contact_id';
    const rows = await this.databaseHandle
      .insert(tasks)
      .values(
        candidates.map((candidate) => ({
          public_id: generatePublicId('task'),
          organization_id: scope.organizationId,
          kind: TASK_KIND.RULE,
          rule_key: source.rule,
          title: candidate.title.slice(0, 120),
          why: candidate.why?.slice(0, 280) ?? null,
          owner_membership_id: idOrNull(candidate.owner_membership_id),
          owner_role: candidate.owner_membership_id === null ? source.ownerRole : null,
          contact_id: idOrNull(candidate.contact_id),
          [linkColumn]: Number(candidate.record_id),
          branch_id: idOrNull(candidate.branch_id),
          due_at: new Date(candidate.due_at),
          priority: source.priority,
        })) as never,
      )
      .onConflictDoNothing()
      .returning({ id: tasks.id });
    return rows.length;
  }

  /** TK10: the open tasks of the rules the app handles here that have fallen due. */
  async findDueClinozySteps(options: {
    organizationId: number;
    rules: readonly TaskRule[];
  }): Promise<ClinozyStepTask[]> {
    if (options.rules.length === 0) return [];
    const rows = await this.databaseHandle
      .select({
        taskId: tasks.id,
        rule: tasks.rule_key,
        contactId: tasks.contact_id,
        firstName: contacts.first_name,
        branchId: tasks.branch_id,
        appointmentId: tasks.appointment_id,
        invoiceId: tasks.invoice_id,
        visitDate: sql<string | null>`to_char(${appointments.appointment_date}, 'DD Mon')`,
        visitTime: sql<string | null>`to_char(${appointments.start_time}, 'HH24:MI')`,
        appointmentDate: sql<string | null>`${appointments.appointment_date}::text`,
        startTime: sql<string | null>`${appointments.start_time}::text`,
        reminderStatus: appointments.reminder_status,
        invoiceNumber: invoices.invoice_number,
        dueAmount: sql<string | null>`${invoices.due_amount}::text`,
      })
      .from(tasks)
      .leftJoin(contacts, eq(contacts.id, tasks.contact_id))
      .leftJoin(appointments, eq(appointments.id, tasks.appointment_id))
      .leftJoin(invoices, eq(invoices.id, tasks.invoice_id))
      .where(
        and(
          eq(tasks.organization_id, options.organizationId),
          eq(tasks.kind, TASK_KIND.RULE),
          eq(tasks.status, TASK_STATUS.OPEN),
          isNull(tasks.deleted_at),
          inArray(tasks.rule_key, [...options.rules]),
          lte(tasks.due_at, sql`now()`),
        ),
      )
      .orderBy(asc(tasks.due_at), asc(tasks.id))
      .limit(TASK_RULES_TASKS_PER_RULE);
    return rows.map((row) => ({ ...row, rule: row.rule as TaskRule }));
  }

  /**
   * A queued WhatsApp message from the app (no author) on the person's stream — the outbox the
   * messaging service delivers — marked with what it is for (`automationKind`, D78). TK10's outreach moves
   * the contact's activity times and a `new` lead to `contacted`, as a person's send does (M7,
   * 5.10); a notice (`isNotice` — a booking message, a receipt) moves only the last activity, so
   * a question the person asked still waits for a person (the `reply` rule).
   */
  async queueClinozyMessage(options: {
    organizationId: number;
    contactId: number;
    body: string;
    link: ClinozyMessageLink;
    automationKind: ContactActivityAutomationKind;
    isNotice?: boolean;
  }): Promise<void> {
    await this.databaseHandle.insert(contact_activities).values({
      public_id: generatePublicId('contactActivity'),
      organization_id: options.organizationId,
      contact_id: options.contactId,
      type: 'whatsapp',
      direction: 'sent',
      body: options.body.slice(0, 1000),
      delivery_status: 'queued',
      automation_kind: options.automationKind,
      ...options.link,
    } as never);
    const latest = (column: AnyPgColumn) =>
      sql`greatest(coalesce(${column}, '-infinity'::timestamptz), now())`;
    if (options.isNotice === true) {
      await this.databaseHandle
        .update(contacts)
        .set({ last_activity_at: latest(contacts.last_activity_at) } as never)
        .where(eq(contacts.id, options.contactId));
    } else {
      await this.databaseHandle
        .update(contacts)
        .set({
          last_activity_at: latest(contacts.last_activity_at),
          last_sent_at: latest(contacts.last_sent_at),
          default_channel: 'whatsapp',
        } as never)
        .where(eq(contacts.id, options.contactId));
      await this.databaseHandle
        .update(leads)
        .set({
          status: 'contacted',
          updated_at: databaseUpdatedAtTimestamp(leads.created_at),
        } as never)
        .where(
          and(
            eq(leads.contact_id, options.contactId),
            eq(leads.status, 'new'),
            isNull(leads.deleted_at),
          ),
        );
    }
  }

  /**
   * Claims a booking's next message before it is written (TK10 `confirm`, D78 WC-5, WC-6; bug 104):
   * moves the booking's reminder status to `to` — only from one of `from`, only while the booking
   * is live, in one of `statuses` and still at the `slot` the message's text was written for.
   * False (write nothing — the next run writes the right message) when any of that changed.
   *
   * @remarks
   * - **Algorithm:** one conditional `UPDATE … RETURNING`: it takes the booking's row lock before
   *   the message exists, and Postgres checks the conditions again on the row as last committed —
   *   so a move, cancel, no-show or delete saved after the run read the booking is seen here (or
   *   waits for the run and then stops the queued message), and a move's reset to `not_sent` is
   *   never overwritten by a status the run read before it.
   */
  async claimBookingMessage(options: {
    appointmentId: number;
    slot: { appointmentDate: string; startTime: string; branchId: number | null };
    statuses: readonly string[];
    from: readonly string[];
    to: string;
  }): Promise<boolean> {
    const rows = await this.databaseHandle
      .update(appointments)
      .set({ reminder_status: options.to } as never)
      .where(
        and(
          eq(appointments.id, options.appointmentId),
          isNull(appointments.deleted_at),
          inArray(appointments.status, [...options.statuses]),
          inArray(appointments.reminder_status, [...options.from]),
          sql`${appointments.appointment_date} = ${options.slot.appointmentDate}::date`,
          sql`${appointments.start_time} = ${options.slot.startTime}::time`,
          options.slot.branchId === null
            ? undefined
            : eq(appointments.branch_id, options.slot.branchId),
        ),
      )
      .returning({ id: appointments.id });
    return rows.length > 0;
  }

  /**
   * TK10 `gone_quiet`: a re-target lead for the person (5, `retarget_reason`) — none when they have
   * an open lead already (L6); true when it opened one.
   */
  async openRetargetLead(options: {
    organizationId: number;
    contactId: number;
    branchId: number | null;
    reason: string;
  }): Promise<boolean> {
    const rows = await this.databaseHandle
      .insert(leads)
      .values({
        public_id: generatePublicId('lead'),
        organization_id: options.organizationId,
        contact_id: options.contactId,
        source: 'retarget',
        kind: 'retarget',
        retarget_reason: options.reason,
        branch_id: options.branchId,
      } as never)
      .onConflictDoNothing()
      .returning({ id: leads.id });
    return rows.length > 0;
  }

  /**
   * WC-17 (D35, D79): the patients whose last visit — checked in or completed — is at least
   * `afterDays` ago, who gave marketing consent, have nothing booked from today on (clinic time —
   * a booking left open on a past day blocks nothing, iteration 16 TR8, the rules' own
   * `nothingBooked`), no open lead and no re-target lead since that visit; oldest visit first, a
   * batch per run.
   */
  async findLapsedPatients(options: {
    organizationId: number;
    timeZone: string;
    afterDays: number;
  }): Promise<LapsedPatient[]> {
    const { organizationId, timeZone, afterDays } = options;
    const rows = (
      await this.databaseHandle.execute<{
        contact_id: string | number;
        branch_id: string | number | null;
      }>(sql`select ${contacts.id} as contact_id,
        last_visit.branch_id as branch_id
      from ${patients}
      join ${contacts} on ${contacts.id} = ${patients.contact_id}
      cross join lateral (
        select ${appointments.branch_id} as branch_id,
          ((${appointments.appointment_date} + ${appointments.start_time}) at time zone ${timeZone}) as visited_at
        from ${appointments}
        where ${appointments.contact_id} = ${contacts.id}
          and ${appointments.deleted_at} is null
          and ${appointments.status} in ('checked_in', 'completed')
        order by ${appointments.appointment_date} desc, ${appointments.start_time} desc
        limit 1
      ) as last_visit
      where ${patients.organization_id} = ${organizationId}
        and ${patients.deleted_at} is null
        and ${contacts.deleted_at} is null
        and ${contacts.has_marketing_consent}
        and last_visit.visited_at <= now() - make_interval(days => ${afterDays})
        and ${nothingBooked({ organizationId, timeZone }, contacts.id)}
        and not exists (select 1 from ${leads} as open_lead
          where open_lead.contact_id = ${contacts.id} and open_lead.deleted_at is null
            and open_lead.status in (${sql.join(
              LEAD_OPEN_STATUS_VALUES.map((status) => sql`${status}`),
              sql`, `,
            )}))
        and not exists (select 1 from ${leads} as retargeted
          where retargeted.contact_id = ${contacts.id} and retargeted.kind = 'retarget'
            and retargeted.created_at >= last_visit.visited_at)
      order by last_visit.visited_at, ${contacts.id}
      limit ${TASK_RULES_TASKS_PER_RULE}`)
    ).rows;
    return rows.map((row) => ({
      contactId: Number(row.contact_id),
      branchId: idOrNull(row.branch_id),
    }));
  }

  /** TK10: closes a task whose step the app took — done by the app, marked handled. */
  async closeTaskByClinozy(taskId: number): Promise<void> {
    await this.databaseHandle
      .update(tasks)
      .set(closedByClinozy({ isHandled: true }))
      .where(and(eq(tasks.id, taskId), eq(tasks.status, TASK_STATUS.OPEN)));
  }
}

/**
 * A task closed by the server (TK4, TK10): outcome `done`, done by the app, no resolver;
 * `isHandled` when the app took its step rather than its record changing.
 */
function closedByClinozy(options: { isHandled: boolean }): never {
  return {
    status: TASK_STATUS.DONE,
    outcome: TASK_OUTCOME.DONE,
    result_text: TASK_DONE_BY_CLINOZY,
    is_resolved_automatically: true,
    is_handled_by_clinozy: options.isHandled,
    resolved_at: sql`now()`,
    resolved_by_membership_id: null,
    snoozed_until: null,
    snooze_label: null,
    updated_at: databaseUpdatedAtTimestamp(tasks.created_at),
  } as never;
}

/**
 * A rule's candidates (TK4): its records that qualify and open now, without an open task of the
 * rule — nor one a person resolved, or whose step the app took (TK10), since the condition began
 * (`anchor_at`; without one, for the same due moment) — earliest due first. A task the app closed because its record changed keeps
 * nothing quiet: when the record qualifies again, a fresh task opens.
 */
function candidatesQuery(scope: TaskRuleScope, source: TaskRuleSource): SQL {
  const { columns } = source;
  const prefix = TASK_SOURCE_KEY_PREFIX[source.link ?? 'contact_id'];
  // An open task that a move took along is finished for the visit as it is now
  const settledAt = source.tracksAnchor
    ? sql`coalesce(${tasks.resolved_at}, ${tasks.created_at})`
    : sql`${tasks.created_at}`;
  const sameOccasion =
    columns.anchorAt === null
      ? sql`${tasks.due_at} = candidate.due_at`
      : sql`${settledAt} >= candidate.anchor_at`;
  return sql`select * from (
    select ${source.recordId} as record_id,
      ${columns.contactId} as contact_id,
      ${columns.branchId} as branch_id,
      ${columns.ownerMembershipId} as owner_membership_id,
      ${source.due(sql`now()`)} as due_at,
      ${columns.title} as title,
      ${columns.why} as why,
      ${columns.anchorAt ?? sql`null::timestamptz`} as anchor_at
    from ${source.from}
    where ${source.organizationColumn} = ${scope.organizationId}
      and ${source.qualifies} and ${source.opens}
  ) as candidate
  where not exists (select 1 from ${tasks}
      where ${tasks.organization_id} = ${scope.organizationId}
        and ${tasks.rule_key} = ${source.rule}
        and ${tasks.source_key} = ${prefix} || ':' || candidate.record_id
        and ${tasks.deleted_at} is null
        and (${tasks.status} <> ${TASK_STATUS.DONE}
          or ((not ${tasks.is_resolved_automatically} or ${tasks.is_handled_by_clinozy})
            and ${sameOccasion})))
  order by candidate.due_at, candidate.record_id
  limit ${TASK_RULES_TASKS_PER_RULE}`;
}

/** Worker-only factory — a handle pinned to one organization's context (TK4). */
export function createWorkerTaskRulesRepository(
  databaseHandle: WorkerDatabaseHandle,
): TaskRulesRepository {
  assertWorkerDatabaseContext(['organization']);
  return new TaskRulesRepository(databaseHandle);
}
