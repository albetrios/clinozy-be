import type { WorkerDatabaseHandle } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { taskRuleSources } from '@/domains/app/sub-domains/tasks/task-rule-conditions.repository.js';
import { createWorkerTaskRuleMessagesRepository } from '@/domains/app/sub-domains/tasks/task-rule-messages.repository.js';
import {
  type ContactActivityAutomationKind,
  CONTACT_ACTIVITY_AUTOMATION_KIND,
} from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.constants.js';
import {
  APPOINTMENT_REMINDER_STATUS,
  APPOINTMENT_STATUS,
} from '@/domains/app/sub-domains/appointments/appointments.constants.js';
import {
  type ClinozyMessageLink,
  type ClinozyStepTask,
  createWorkerTaskRulesRepository,
  type TaskRulesOrganization,
  type TaskRulesRepository,
  type TaskRuleSwitch,
} from '@/domains/app/sub-domains/tasks/task-rules.repository.js';
import {
  TASK_AUTOMATIC_RULE_VALUES,
  TASK_RULE,
  type TaskRule,
} from '@/domains/app/sub-domains/tasks/tasks.constants.js';
import { queueClinozyMessages } from './task-rules-messages.processor.js';
import { TASK_RULES_GONE_QUIET_REASON } from './task-rules.constants.js';
import { paiseOf, rupees } from '@/shared/utils/validation/record-fields.util.js';
import { tellTaskReleases } from '@/domains/app/sub-domains/tasks/tasks.access-release.js';

/**
 * What one organization's run did (the job's return value, logged as `task-rules.completed`).
 *
 * @remarks
 * - **Notes:** `wokenCount` — snoozed tasks open again; `closedCount` — tasks closed as done by
 *   the app because their record changed; `rewordedCount` — open tasks whose words took the
 *   record's amount as it is now (iteration 16 TR4); `openedCount` — new rule tasks; `handledCount` — steps
 *   "Let the app handle" took; `messageCount` — booking messages and receipts queued (D78);
 *   `retargetCount` — re-target leads opened for lapsed patients (D35, WC-17); `releasedCount` —
 *   open tasks taken from an owner who can no longer own them (iteration 21, QA #171).
 */
export interface TaskRulesRunCounts {
  wokenCount: number;
  closedCount: number;
  rewordedCount: number;
  openedCount: number;
  handledCount: number;
  messageCount: number;
  retargetCount: number;
  releasedCount: number;
}

/** A rule with no saved switch is on, by hand (TK10). */
function isOn({
  switches,
  rule,
}: {
  switches: Map<string, TaskRuleSwitch>;
  rule: TaskRule;
}): boolean {
  return switches.get(rule)?.isOn ?? true;
}

/**
 * The message the app sends for a `confirm`, `payment_due` or `feedback` task (TK10), with its kind
 * (D78).
 */
function clinozyMessageOf(step: ClinozyStepTask): {
  body: string;
  link: ClinozyMessageLink;
  automationKind: ContactActivityAutomationKind;
} | null {
  const first = step.firstName ?? 'there';
  if (step.rule === TASK_RULE.CONFIRM && step.appointmentId !== null) {
    return {
      body: `Hi ${first}, this is a reminder of your visit on ${step.visitDate} at ${step.visitTime}. Reply YES to confirm.`,
      link: { appointment_id: step.appointmentId },
      automationKind: CONTACT_ACTIVITY_AUTOMATION_KIND.BOOKING_CONFIRM,
    };
  }
  if (step.rule === TASK_RULE.PAYMENT_DUE && step.invoiceId !== null) {
    const due = rupees(paiseOf(step.dueAmount) / 100);
    const invoice = step.invoiceNumber ?? '-';
    return {
      body: `Hi ${first}, ${due} is still due on invoice ${invoice}. You can pay at your next visit, or reply here and we will help.`,
      link: { invoice_id: step.invoiceId },
      automationKind: CONTACT_ACTIVITY_AUTOMATION_KIND.PAYMENT_REMINDER,
    };
  }
  if (step.rule === TASK_RULE.FEEDBACK) {
    return {
      body: `Hi ${first}, thank you for visiting us. How was your visit? Reply with a number from 1 (poor) to 5 (great).`,
      link: step.appointmentId === null ? {} : { appointment_id: step.appointmentId },
      automationKind: CONTACT_ACTIVITY_AUTOMATION_KIND.FEEDBACK_REQUEST,
    };
  }
  return null;
}

/** D78: a `confirm` task whose booking was already asked by its booking messages needs no message. */
function alreadyAsked(step: ClinozyStepTask): boolean {
  return (
    step.rule === TASK_RULE.CONFIRM &&
    step.reminderStatus !== null &&
    step.reminderStatus !== APPOINTMENT_REMINDER_STATUS.NOT_SENT
  );
}

/**
 * TK10 "Let the app handle": takes one due task's step — the confirmation, payment reminder or
 * review request on WhatsApp, or a re-target lead for `gone_quiet` — and closes it as done by
 * the app; false (the task stays for a person) when there is nobody to message.
 */
async function takeClinozyStep(options: {
  repository: TaskRulesRepository;
  organizationId: number;
  step: ClinozyStepTask;
}): Promise<boolean> {
  const { repository, organizationId, step } = options;
  if (step.contactId === null) return false;
  if (step.rule === TASK_RULE.GONE_QUIET) {
    await repository.openRetargetLead({
      organizationId,
      contactId: step.contactId,
      branchId: step.branchId,
      reason: TASK_RULES_GONE_QUIET_REASON,
    });
  } else if (!alreadyAsked(step)) {
    const message = clinozyMessageOf(step);
    if (message === null) return false;
    // Bug 104: the booking is claimed before its confirm is written — still scheduled, at the slot
    // the text names, not asked yet; a booking changed since the run read it waits for the next run.
    if (step.rule === TASK_RULE.CONFIRM && step.appointmentId !== null) {
      const isClaimed = await repository.claimBookingMessage({
        appointmentId: step.appointmentId,
        slot: {
          appointmentDate: String(step.appointmentDate),
          startTime: String(step.startTime),
          branchId: null,
        },
        statuses: [APPOINTMENT_STATUS.SCHEDULED],
        from: [APPOINTMENT_REMINDER_STATUS.NOT_SENT],
        to: APPOINTMENT_REMINDER_STATUS.CONFIRM_REQUESTED,
      });
      if (!isClaimed) return false;
    }
    await repository.queueClinozyMessage({ organizationId, contactId: step.contactId, ...message });
  }
  await repository.closeTaskByClinozy(step.taskId);
  return true;
}

/**
 * WC-17 (D35, D79): a re-target lead — no owner, the counsellor queue — for each patient whose last
 * visit is the clinic's `retarget_after_days` ago, with marketing consent and nothing booked; staff
 * send the first message. Answers how many it opened.
 */
async function openLapsedPatientLeads({
  repository,
  organization,
}: {
  repository: TaskRulesRepository;
  organization: TaskRulesOrganization;
}): Promise<number> {
  let opened = 0;
  for (const patient of await repository.findLapsedPatients({
    organizationId: organization.id,
    timeZone: organization.timeZone,
    afterDays: organization.retargetAfterDays,
  })) {
    const isNew = await repository.openRetargetLead({
      organizationId: organization.id,
      contactId: patient.contactId,
      branchId: patient.branchId,
      reason: `No visit in ${organization.retargetAfterDays} days`,
    });
    if (isNew) opened += 1;
  }
  return opened;
}

/**
 * Runs one organization's task rules (TK4, TK7, TK10): wakes the snoozed tasks whose time came,
 * closes each rule's tasks whose record changed (done by the app), opens the tasks of the rules
 * that are on for the records that qualify, and takes the step of the due tasks the app handles.
 *
 * @remarks
 * - **Algorithm:** inside the organization's context (one transaction), holding the organization's
 *   run lock ({@link TaskRulesRepository.lockRun} — two runs at once take turns) and its active members'
 *   rows `FOR SHARE` ({@link TaskRulesRepository.holdMembers} — an owner it picks cannot lose access
 *   before the run commits): first the open tasks whose owner can no longer own them go back to a
 *   queue ({@link TaskRulesRepository.releaseUnworkable}); then per rule (10.A.10, in the
 *   Rules popover's order) close first, then bring the words of the open tasks whose words carry
 *   money up to date (iteration 16 TR4 — {@link TaskRulesRepository.refreshTaskWords}), then open —
 *   so a moved record's task closes and its fresh one opens in the same run. A rule that is off opens nothing (its open tasks are hidden from
 *   the list, TK10) but its tasks still close when their record changes. Then the due tasks of the
 *   rules set to "Let the app handle" (and on) take their step, and the booking messages and
 *   receipts go into the queue (D78, {@link queueClinozyMessages}). At most a batch per rule per
 *   run — the next run picks up the rest. Last, the organization's owner is told of the tasks the
 *   run handed on, once per member ({@link tellTaskReleases}).
 * - **Failure modes:** a database error rolls the whole run back and propagates, so BullMQ retries;
 *   running it twice opens nothing twice (one open task per rule per record, TK4), and two runs at
 *   once take each step and queue each notice once (the run lock).
 * - **Side effects:** inserts and updates on `app.tasks`; for the app's steps, queued WhatsApp
 *   entries on `app.contact_activities` (with the contact's activity times), a booking's reminder
 *   status, re-target leads on `app.leads`.
 */
export async function runTaskRulesJob({
  databaseHandle,
  organizationPublicId,
}: {
  databaseHandle: WorkerDatabaseHandle;
  organizationPublicId: string;
}): Promise<TaskRulesRunCounts> {
  const repository = createWorkerTaskRulesRepository(databaseHandle);
  const organization = await repository.findOrganization(organizationPublicId);
  const counts: TaskRulesRunCounts = {
    wokenCount: 0,
    closedCount: 0,
    rewordedCount: 0,
    openedCount: 0,
    handledCount: 0,
    messageCount: 0,
    retargetCount: 0,
    releasedCount: 0,
  };
  if (organization === null) return counts;
  await repository.lockRun(organization.id);
  // Iteration 21 (QA #171): the members held for the run, so every owner it picks stays one; a
  // task stuck with someone who cannot open it goes back to a queue.
  await repository.holdMembers(organization.id);
  counts.releasedCount = await repository.releaseUnworkable(organization.id);
  const scope = { organizationId: organization.id, timeZone: organization.timeZone };
  counts.wokenCount = await repository.wakeSnoozed(organization.id);
  const switches = await repository.findRuleSwitches(organization.id);
  for (const source of taskRuleSources(scope)) {
    counts.closedCount += await repository.closeGoneTasks({
      organizationId: organization.id,
      source,
    });
    counts.rewordedCount += await repository.refreshTaskWords({
      organizationId: organization.id,
      source,
    });
    if (isOn({ switches, rule: source.rule }))
      counts.openedCount += await repository.openTasks({ scope, source });
  }
  const handledRules = TASK_AUTOMATIC_RULE_VALUES.filter(
    (rule) => isOn({ switches, rule }) && switches.get(rule)?.isAutomatic === true,
  );
  for (const step of await repository.findDueClinozySteps({
    organizationId: organization.id,
    rules: handledRules,
  })) {
    if (await takeClinozyStep({ repository, organizationId: organization.id, step }))
      counts.handledCount += 1;
  }
  counts.retargetCount = await openLapsedPatientLeads({ repository, organization });
  counts.messageCount = await queueClinozyMessages({
    repository,
    messages: createWorkerTaskRuleMessagesRepository(databaseHandle),
    organization,
  });
  // One notice per member whose tasks the run handed on, however many steps moved them.
  await tellTaskReleases({ organizationId: organization.id, released: repository.takeReleases() });
  logger.info({ organizationPublicId, ...counts }, 'task-rules.completed');
  return counts;
}
