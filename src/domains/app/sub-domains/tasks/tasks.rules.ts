import { APP_PERMISSIONS, canAny } from '@/domains/app/app.permissions.js';
import {
  type BaseRecordRow,
  findMembershipIdOfUser,
  resolveRecordIds,
} from '@/domains/app/base-record.repository.js';
import type {
  BaseRecordActionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { ContactsRepository } from '@/domains/app/sub-domains/contacts/contacts.repository.js';
import {
  CONTACT_ACTIVITY_BODY_MAX,
  CONTACT_ACTIVITY_TYPE,
} from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.constants.js';
import { ContactActivitiesRepository } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.repository.js';
import {
  claimLeadForCaller,
  followLeadOwner,
  lockOpenLead,
} from '@/domains/app/sub-domains/leads/leads.rules.js';
import { LeadsRepository } from '@/domains/app/sub-domains/leads/leads.repository.js';
import { AppointmentsRepository } from '@/domains/app/sub-domains/appointments/appointments.repository.js';
import { PatientCheckInsRepository } from '@/domains/app/sub-domains/patients/patient-check-ins/patient-check-ins.repository.js';
import { PATIENT_CHECK_IN_FEEL } from '@/domains/app/sub-domains/patients/patient-check-ins/patient-check-ins.constants.js';
import { patientFileValueLabel } from '@/domains/app/sub-domains/patients/patients.constants.js';
import {
  organizationToday,
  writePatientFileActivity,
} from '@/domains/app/sub-domains/patients/patients.rules.js';
import {
  ConflictError,
  ForbiddenError,
  fieldValidationError,
  MISSING_PERMISSION_REASON,
  NotFoundError,
} from '@/shared/errors/index.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import {
  TASK_CLINICAL_REASON_READERS,
  TASK_DONE_ACTIVITY_LABEL,
  TASK_OPEN_STATUS_VALUES,
  TASK_HAND_KIND_VALUES,
  TASK_HAND_OUTCOME_VALUES,
  TASK_KIND,
  TASK_NO_ANSWER_SNOOZE_HOURS,
  TASK_OUTCOME,
  TASK_OWNER_ROLE,
  TASK_PATIENT_OUTCOME_VALUES,
  TASK_RULE,
  TASK_RULE_OUTCOMES,
  TASK_STATUS,
  type TaskClinicalLink,
  type TaskOutcome,
  type TaskRule,
} from './tasks.constants.js';
import { ReassignTaskDto, ResolveTaskDto, type ResolveTaskInput } from './tasks.dto.js';
import { tellTaskReleases } from './tasks.access-release.js';
import type { TasksRepository } from './tasks.repository.js';
import { openRuleTask, organizationClock, TASK_RECORD_LINK_VALUES } from './tasks.rule-tasks.js';
import { tasks } from './tasks.schema.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { MILLISECONDS_PER_DAY, MILLISECONDS_PER_HOUR } from '@/shared/constants/ttl.constants.js';
import { serverDate, serverNow } from '@/shared/utils/infrastructure/server-clock.util.js';

const contactsRepository = new ContactsRepository();
const leadsRepository = new LeadsRepository();
const appointmentsRepository = new AppointmentsRepository();
const checkInsRepository = new PatientCheckInsRepository();
const contactActivitiesRepository = new ContactActivitiesRepository();

/** The score a "Doing well" check-in records — a Better day (D74). */
const DOING_WELL_SCORE = 8;

/** The follow-ups set on resolve, by their write context — set by the action, read by `decorate`. */
const nextTasks = new WeakMap<BaseRecordWriteContext, string>();

/** A task that is done takes no more actions (`409 transition_not_allowed`). */
function assertNotDone({ existing, action }: { existing: BaseRecordRow; action: string }): void {
  if (existing.status !== TASK_STATUS.DONE) return;
  throw new ConflictError('errors:recordTransitionNotAllowed', {
    action,
    status: String(existing.status),
  }).withReason('transition_not_allowed');
}

/** The outcomes that write only the task itself — nothing else is made or moved by them. */
const ANSWER_ONLY_OUTCOMES: readonly TaskOutcome[] = [
  TASK_OUTCOME.DONE,
  TASK_OUTCOME.HAPPY,
  TASK_OUTCOME.LOG_CHECK_IN,
];

/** How long after the rules closed a task the answer that caused it may still complete the close. */
const ANSWER_AFTER_CLOSE_MS = 15 * 60 * 1000;

/**
 * The rules whose condition the answer's own record ends: a booking (`rebook`, `next_visit`), a
 * check-in or review (`feedback`, `aftercare`). A `reply` waits for a message and a `confirm` for a
 * confirmation, whatever was booked: theirs stay a person's close, or the rule would ask again.
 */
const RULES_ENDED_BY_A_RECORD: readonly unknown[] = [
  TASK_RULE.REBOOK,
  TASK_RULE.NEXT_VISIT,
  TASK_RULE.FEEDBACK,
  TASK_RULE.AFTERCARE,
];

/**
 * Whether an answer completes a task the rules closed first: the member saved the answer's own
 * record (`record_saved` — "Rebooked" and its booking), and that very record made the rules close
 * the task a moment before the answer came. The close then takes the answer's words, its note and
 * who gave it. A task a person closed or answered, or whose step the app took, stays as it is.
 */
function completesAutomaticClose(options: {
  existing: BaseRecordRow;
  body: ResolveTaskInput;
}): boolean {
  const { existing, body } = options;
  return (
    body.record_saved === true &&
    existing.status === TASK_STATUS.DONE &&
    existing.is_resolved_automatically === true &&
    existing.is_handled_by_clinozy !== true &&
    existing.resolved_by_membership_id === null &&
    existing.rule_key !== TASK_RULE.CLAIM &&
    ANSWER_ONLY_OUTCOMES.includes(body.outcome) &&
    existing.resolved_at instanceof Date &&
    serverNow() - existing.resolved_at.getTime() < ANSWER_AFTER_CLOSE_MS
  );
}

/**
 * Whether the close leaves the rule awake: the answer's saved record ended its condition, so when
 * that record goes (the new visit is cancelled) the rule asks again, as after a close of its own —
 * whichever of the two came first. Any other close by a person keeps it quiet (TK4), and a call-back
 * a member answered is a call that was made (TR4). A `next_visit` answer stays awake only when its
 * record is a booking ahead: a follow-up date is the person's own plan, and clearing it later does
 * not ask again (iteration 21, S3 review).
 */
async function leavesRuleAwake(options: {
  existing: BaseRecordRow;
  body: ResolveTaskInput;
  context: BaseRecordWriteContext;
}): Promise<boolean> {
  const { existing, body } = options;
  const awake =
    body.record_saved === true &&
    ANSWER_ONLY_OUTCOMES.includes(body.outcome) &&
    existing.rule_key !== TASK_RULE.CALL_BACK &&
    (existing.is_resolved_automatically === true ||
      RULES_ENDED_BY_A_RECORD.includes(existing.rule_key));
  if (!awake || existing.rule_key !== TASK_RULE.NEXT_VISIT) return awake;
  return hasVisitAhead({ contactId: existing.contact_id, context: options.context });
}

/** Whether the task's person has a scheduled or confirmed visit from the organization's today. */
async function hasVisitAhead(options: {
  contactId: unknown;
  context: BaseRecordWriteContext;
}): Promise<boolean> {
  if (typeof options.contactId !== 'number') return false;
  const contact = await contactsRepository.findById(options.contactId);
  if (!contact) return false;
  const publicId = String(contact.public_id);
  const { next } = await appointmentsRepository.findLastAndNextVisits({
    organizationId: options.context.organizationId,
    contactPublicIds: [publicId],
    today: await organizationToday(options.context),
  });
  return next.has(publicId);
}

/**
 * The members a reassign or a resolve writes about, held `FOR SHARE` in id order before the task
 * row (S1 and S3 review): the caller (who resolves, changes the owner or claims the lead), the new
 * owner of a reassign or of "What's next", the task's owner now, and its lead's owner (the owner a
 * claim or a move replaces stays on the lead's team). A sweep holds its members `FOR UPDATE` in id
 * order, then the tasks, and a membership leave its member, then the leads, then the tasks: both
 * then take them in the same order, so a change of one of these members waits for this write (or
 * this write for it) and no cycle closes. An unknown id holds nothing; the action refuses it.
 */
async function holdMembersOfAction(options: {
  repository: TasksRepository;
  organizationId: number;
  publicId: string;
  action: string;
  body: unknown;
  userId: number | null;
}): Promise<void> {
  const { repository, organizationId, action } = options;
  if (action !== 'reassign' && action !== 'resolve') return;
  const body = (options.body ?? {}) as {
    owner_membership_id?: unknown;
    next?: { owner_membership_id?: unknown } | null;
  };
  const newOwner =
    action === 'reassign' ? body.owner_membership_id : body.next?.owner_membership_id;
  const ids = new Set<number>();
  const add = (id: unknown) => {
    if (typeof id === 'number') ids.add(id);
  };
  if (typeof newOwner === 'string') {
    add(
      (await resolveRecordIds({ table: memberships, organizationId, publicIds: [newOwner] })).get(
        newOwner,
      ),
    );
  }
  add(await findMembershipIdOfUser({ organizationId, userId: options.userId }));
  const taskId = (
    await resolveRecordIds({ table: tasks, organizationId, publicIds: [options.publicId] })
  ).get(options.publicId);
  const task = taskId === undefined ? null : await repository.findById(taskId);
  add(task?.owner_membership_id);
  if (typeof task?.lead_id === 'number') {
    add((await leadsRepository.findById(task.lead_id))?.owner_membership_id);
  }
  for (const membershipId of [...ids].sort((first, second) => first - second)) {
    // Its documented side effect: the row held `FOR SHARE` until the write commits.
    await repository.memberCanOwnTask({
      organizationId,
      membershipId,
      branchId: null,
      forShare: true,
    });
  }
}

/**
 * LT25 (QA #143): a task a person closes writes one `system` line on its person's timeline, linked
 * to the task — read only by holders of `task:read` (the entry's link gate, M10). The rules' own
 * closes and `no_answer` write none; a task about nobody has no timeline.
 */
async function writeTaskDoneActivity(options: {
  task: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { task, context } = options;
  if (typeof task.contact_id !== 'number') return;
  const words = typeof task.result_text === 'string' ? ` · ${task.result_text}` : '';
  await contactActivitiesRepository.insert({
    organization_id: context.organizationId,
    contact_id: task.contact_id,
    type: CONTACT_ACTIVITY_TYPE.SYSTEM,
    body: `${TASK_DONE_ACTIVITY_LABEL}: ${String(task.title)}${words}`.slice(
      0,
      CONTACT_ACTIVITY_BODY_MAX,
    ),
    task_id: task.id,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
}

/** TK7, TK9: a rule task is never changed or deleted by hand (`409 rule_task`). */
function assertMadeByHand(existing: BaseRecordRow): void {
  if ((TASK_HAND_KIND_VALUES as readonly unknown[]).includes(existing.kind)) return;
  throw new ConflictError('errors:taskRuleTask').withReason('rule_task');
}

/**
 * D81 TASKS-M2: the outcomes a task offers — its rule's, or a task made by hand's — else a 400 on
 * `outcome` naming them (a feedback outcome on another task would write its effect there).
 */
function assertOutcomeOffered({
  existing,
  outcome,
}: {
  existing: BaseRecordRow;
  outcome: TaskOutcome;
}): void {
  const offered =
    existing.kind === TASK_KIND.RULE
      ? (TASK_RULE_OUTCOMES[existing.rule_key as TaskRule] ?? [])
      : TASK_HAND_OUTCOME_VALUES;
  if (offered.includes(outcome)) return;
  throw fieldValidationError({
    field: 'outcome',
    messageKey: 'errors:validation.taskOutcomeNotOffered',
    messageParams: { outcomes: offered.join(', ') },
  });
}

/**
 * D81 TASKS-M3: a task's action that moves its lead (a claim, a reassign) needs what moving the lead
 * itself needs — `lead:update` — else a 403 `missing_permission`.
 */
async function assertCanMoveLead(context: BaseRecordWriteContext): Promise<void> {
  if (await context.can(APP_PERMISSIONS.LEAD_UPDATE)) return;
  throw new ForbiddenError('errors:taskLeadNeedsPermission', {
    permission: APP_PERMISSIONS.LEAD_UPDATE,
  }).withReason(MISSING_PERMISSION_REASON);
}

/**
 * TK6: exactly one of a member and a role queue; a member must be active here and hold
 * `task:read` (400 `owner_membership_id`), and so must the role a queue names — a queue nobody can
 * see is refused the same way (400 `owner_role`, D83 (5), QA C6). A member must also see the task's
 * branch (`branchId` — they work there or read every branch), else 400 `owner_membership_id`
 * `taskOwnerCannotSeeBranch` (iteration 21, QA #171): they could not open it.
 */
async function assertOwner(options: {
  repository: TasksRepository;
  context: BaseRecordWriteContext;
  memberId: unknown;
  role: unknown;
  branchId: number | null;
  prefix?: string;
}): Promise<void> {
  const { memberId, role } = options;
  const field = (name: string) => `${options.prefix ?? ''}${name}`;
  const hasMember = memberId !== undefined && memberId !== null;
  const hasRole = role !== undefined && role !== null;
  if (hasMember === hasRole) {
    throw fieldValidationError({
      field: field(hasMember ? 'owner_role' : 'owner_membership_id'),
      messageKey: 'errors:validation.taskOwnerOrQueue',
    });
  }
  if (!hasMember) {
    const queueCanWork = await options.repository.roleQueueHolds({
      organizationId: options.context.organizationId,
      roleKey: String(role),
      code: APP_PERMISSIONS.TASK_READ,
    });
    if (!queueCanWork) {
      throw fieldValidationError({
        field: field('owner_role'),
        messageKey: 'errors:validation.taskQueueCannotWork',
      });
    }
    return;
  }
  // The member's row held first (S1 review): a pause or a role change landing now is read as it is.
  const canOwn = await options.repository.memberCanOwnTask({
    organizationId: options.context.organizationId,
    membershipId: memberId as number,
    branchId: options.branchId,
    forShare: true,
  });
  if (canOwn) return;
  const canWork = await options.repository.membershipHolds({
    organizationId: options.context.organizationId,
    membershipId: memberId as number,
    code: APP_PERMISSIONS.TASK_READ,
  });
  throw fieldValidationError({
    field: field('owner_membership_id'),
    messageKey: canWork
      ? 'errors:validation.taskOwnerCannotSeeBranch'
      : 'errors:validation.taskOwnerCannotWork',
  });
}

/**
 * The member who gets the task: public id → internal id here (400 on `field` when it is no member),
 * held until the write commits so their leaving cannot strand the task ({@link resolveRecordIds}).
 */
async function memberIdOf(options: {
  publicId: string | undefined;
  context: BaseRecordWriteContext;
  field: string;
}): Promise<number | undefined> {
  if (options.publicId === undefined) return undefined;
  const id = (
    await resolveRecordIds({
      table: memberships,
      organizationId: options.context.organizationId,
      publicIds: [options.publicId],
      forShare: true,
    })
  ).get(options.publicId);
  if (id === undefined) {
    throw fieldValidationError({
      field: options.field,
      messageKey: 'errors:validation.recordReferenceNotFound',
      messageParams: { id: options.publicId, label: 'team member' },
    });
  }
  return id;
}

/**
 * TK3, TK5: at most one record (400 on the second link), the person's (400 on the link when another
 * contact's); the task takes the record's person when none is sent, and its branch.
 */
async function linkRecord({
  values,
  repository,
}: {
  values: Record<string, unknown>;
  repository: TasksRepository;
}): Promise<void> {
  const links = TASK_RECORD_LINK_VALUES.filter((link) => typeof values[link] === 'number');
  if (links.length > 1) {
    throw fieldValidationError({
      field: links[1]!,
      messageKey: 'errors:validation.taskOneRecord',
    });
  }
  const link = links[0];
  if (link === undefined) return;
  const record = await repository.findRecordContext({ link, id: values[link] as number });
  if (
    record === null ||
    (typeof values.contact_id === 'number' && values.contact_id !== record.contactId)
  ) {
    throw fieldValidationError({
      field: link,
      messageKey: 'errors:validation.taskRecordNotContacts',
    });
  }
  values.contact_id ??= record.contactId;
  values.branch_id = record.branchId;
}

/** TK7: "Doing well" — a Better check-in for the task's patient, with its activity entry. */
async function logDoingWell(options: {
  task: BaseRecordRow;
  patientId: number;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { task, patientId, context } = options;
  const checkIn = await checkInsRepository.insert({
    organization_id: context.organizationId,
    patient_id: patientId,
    appointment_id: task.appointment_id ?? null,
    patient_treatment_id: task.patient_treatment_id ?? null,
    context: String(task.title).slice(0, 80),
    feel: PATIENT_CHECK_IN_FEEL.BETTER,
    score: DOING_WELL_SCORE,
    check_in_date: await organizationToday(context),
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  await writePatientFileActivity({
    context,
    patientId,
    body: `Check-in logged: ${patientFileValueLabel(PATIENT_CHECK_IN_FEEL.BETTER)}, score ${DOING_WELL_SCORE}/10`,
    link: { patient_check_in_id: checkIn.id },
  });
}

/** 10.10: an `unhappy` feedback task opens a call-back — due 18:00 today, the visit's doctor. */
async function openUnhappyCallBack({
  task,
  context,
}: {
  task: BaseRecordRow;
  context: BaseRecordWriteContext;
}) {
  const { timezone } = await context.ports.organizationSettings(context.scope);
  const visit =
    typeof task.appointment_id === 'number'
      ? await appointmentsRepository.findById(task.appointment_id)
      : null;
  await openRuleTask({
    organizationId: context.organizationId,
    rule: TASK_RULE.CALL_BACK,
    title: 'Call back — the patient was unhappy',
    why: (task.note as string | null) ?? (task.result_text as string | null) ?? null,
    ownerMembershipId: (visit?.doctor_membership_id as number | null | undefined) ?? null,
    ownerRole: TASK_OWNER_ROLE.DOCTOR,
    contactId: (task.contact_id as number | null) ?? null,
    link: typeof task.appointment_id === 'number' ? { appointment_id: task.appointment_id } : {},
    branchId: (task.branch_id as number | null) ?? null,
    dueAt: organizationClock({ timeZone: timezone, days: 0, time: '18:00' }),
    priority: 'high',
    userId: context.userId,
  });
}

/**
 * 10.10 "Claim it": a done `claim` task is the lead's own claim (LT17, bug 168) —
 * {@link claimLeadForCaller}, the one the Leads page runs: a colleague's running hold is a 409
 * `lead_held`, a closed lead a 409 `lead_closed`, a caller who is no member a 403, and the team
 * settles the same way. It runs before the task closes, so a refusal leaves the task open.
 */
async function claimLeadOfTask({
  task,
  context,
}: {
  task: BaseRecordRow;
  context: BaseRecordWriteContext;
}) {
  if (typeof task.lead_id !== 'number') return;
  await claimLeadForCaller({ repository: leadsRepository, leadId: task.lead_id, context });
}

/**
 * TK8: a lead task's lead follows its owner — a member with a fresh hold, or the pool — as an
 * assignment of the lead itself does: the replaced owner stays involved, the new one is told.
 */
async function moveLeadOwner(options: {
  leadId: number;
  membershipId: number | null;
  context: BaseRecordWriteContext;
}): Promise<void> {
  // Held first, so the owner it replaces is the one there when this write lands.
  const before = await leadsRepository.findById(options.leadId, { forUpdate: true });
  if (!before) return;
  const { lead_hold_days: holdDays } = await options.context.ports.organizationSettings(
    options.context.scope,
  );
  const row = await leadsRepository.update(
    options.leadId,
    {
      owner_membership_id: options.membershipId,
      held_until:
        options.membershipId === null
          ? null
          : new Date(serverNow() + holdDays * MILLISECONDS_PER_DAY),
    },
    options.context.userId,
  );
  if (row) {
    await followLeadOwner({
      repository: leadsRepository,
      row,
      before,
      context: options.context,
    });
  }
}

/** TK7 "What's next": a follow-up for the same person and record, in the resolve's transaction. */
async function setNextTask(options: {
  task: BaseRecordRow;
  next: NonNullable<ResolveTaskInput['next']>;
  repository: TasksRepository;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { task, next, repository, context } = options;
  const ownerMembershipId = await memberIdOf({
    publicId: next.owner_membership_id,
    context,
    field: 'next.owner_membership_id',
  });
  await assertOwner({
    repository,
    context,
    memberId: ownerMembershipId,
    role: next.owner_role,
    branchId: (task.branch_id as number | null) ?? null,
    prefix: 'next.',
  });
  const links = Object.fromEntries(
    TASK_RECORD_LINK_VALUES.map((link) => [link, task[link] ?? null]),
  );
  const created = await repository.insert({
    organization_id: context.organizationId,
    kind: TASK_KIND.FOLLOW_UP,
    title: next.title,
    why: next.note ?? null,
    owner_membership_id: ownerMembershipId ?? null,
    owner_role: next.owner_role ?? null,
    contact_id: task.contact_id ?? null,
    ...links,
    branch_id: task.branch_id ?? null,
    due_at: new Date(next.due_at),
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  nextTasks.set(context, created.public_id);
}

/** The values a resolve writes — `no_answer` snoozes the task three hours, the rest close it. */
async function resolvedValues(options: {
  existing: BaseRecordRow;
  body: ResolveTaskInput;
  context: BaseRecordWriteContext;
}): Promise<Record<string, unknown>> {
  const { existing, body, context } = options;
  const kept = { result_text: body.result_text ?? null, note: body.note ?? null };
  if (body.outcome === TASK_OUTCOME.NO_ANSWER) {
    return {
      ...kept,
      status: TASK_STATUS.SNOOZED,
      snoozed_until: new Date(serverNow() + TASK_NO_ANSWER_SNOOZE_HOURS * MILLISECONDS_PER_HOUR),
      snooze_label: 'No answer',
    };
  }
  return {
    ...kept,
    status: TASK_STATUS.DONE,
    outcome: body.outcome,
    resolved_at: serverDate(),
    is_resolved_automatically: await leavesRuleAwake({ existing, body, context }),
    resolved_by_membership_id: await findMembershipIdOfUser({
      organizationId: context.organizationId,
      userId: context.userId,
    }),
    snoozed_until: null,
    snooze_label: null,
  };
}

/**
 * TK7: takes an outcome the task offers (D81 TASKS-M2) — its effect on the record (a Better
 * check-in, a call-back, a claimed lead — the claim needs `lead:update`, TASKS-M3), optionally the
 * next step — and answers with the task.
 */
async function resolveTask(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing, context } = input;
  const repository = input.repository as TasksRepository;
  const body = parseWithSchema({ schema: ResolveTaskDto, data: input.input });
  if (!completesAutomaticClose({ existing, body })) assertNotDone({ existing, action: 'resolve' });
  assertOutcomeOffered({ existing, outcome: body.outcome });
  const claimsLead =
    body.outcome === TASK_OUTCOME.DONE &&
    existing.rule_key === TASK_RULE.CLAIM &&
    typeof existing.lead_id === 'number';
  if (claimsLead) await assertCanMoveLead(context);
  if (claimsLead) await claimLeadOfTask({ task: existing, context });
  const patientId =
    typeof existing.contact_id === 'number'
      ? await repository.findPatientIdOfContact(existing.contact_id)
      : null;
  if (
    (TASK_PATIENT_OUTCOME_VALUES as readonly string[]).includes(body.outcome) &&
    patientId === null
  ) {
    throw fieldValidationError({
      field: 'outcome',
      messageKey: 'errors:validation.taskOutcomeNeedsPatient',
    });
  }
  const updated = await repository.update(
    existing.id,
    await resolvedValues({ existing, body, context }),
    context.userId,
  );
  if (!updated) throw new NotFoundError('Task');
  if (body.outcome !== TASK_OUTCOME.NO_ANSWER)
    await writeTaskDoneActivity({ task: updated, context });
  if (body.outcome === TASK_OUTCOME.DOING_WELL && patientId !== null) {
    await logDoingWell({ task: updated, patientId, context });
  }
  if (body.outcome === TASK_OUTCOME.UNHAPPY && existing.rule_key === TASK_RULE.FEEDBACK) {
    await openUnhappyCallBack({ task: updated, context });
  }
  if (body.next) await setNextTask({ task: updated, next: body.next, repository, context });
  return updated;
}

/**
 * TK8: gives a task to a member or a role queue — an owner-change row, and a lead task's lead
 * follows (sub-domain 5's owner and hold), so a lead task's reassign needs `lead:update` (D81
 * TASKS-M3).
 */
async function reassignTask(input: BaseRecordActionInput): Promise<BaseRecordRow> {
  const { existing, context } = input;
  const repository = input.repository as TasksRepository;
  assertNotDone({ existing, action: 'reassign' });
  const body = parseWithSchema({ schema: ReassignTaskDto, data: input.input });
  const memberId = await memberIdOf({
    publicId: body.owner_membership_id,
    context,
    field: 'owner_membership_id',
  });
  const changedByMembershipId = await findMembershipIdOfUser({
    organizationId: context.organizationId,
    userId: context.userId,
  });
  // A claim task given to oneself is the lead's own claim: a colleague's running hold is a 409
  // `lead_held` (S3 review of LT17). Given to another member, it is a manager's override, as a
  // PATCH of the lead's owner is.
  const claimsForCaller =
    existing.rule_key === TASK_RULE.CLAIM &&
    memberId !== undefined &&
    memberId === changedByMembershipId;
  if (typeof existing.lead_id === 'number') {
    await assertCanMoveLead(context);
    // A closed lead keeps its owner: its task is not given on (LT18, bug 168).
    if (!claimsForCaller)
      await lockOpenLead({ repository: leadsRepository, leadId: existing.lead_id });
  }
  await assertOwner({
    repository,
    context,
    memberId,
    role: body.owner_role,
    branchId: (existing.branch_id as number | null) ?? null,
  });
  if (claimsForCaller) await claimLeadOfTask({ task: existing, context });
  const toMember = memberId ?? null;
  const toRole = toMember === null ? (body.owner_role ?? null) : null;
  const fromMember = (existing.owner_membership_id as number | null) ?? null;
  const updated = await repository.update(
    existing.id,
    toMember === null
      ? { owner_membership_id: null, owner_role: toRole }
      : { owner_membership_id: toMember, owner_role: null },
    context.userId,
  );
  if (!updated) throw new NotFoundError('Task');
  await repository.insertOwnerChange({
    organizationId: context.organizationId,
    taskId: existing.id,
    from: {
      membershipId: fromMember,
      role: fromMember === null ? (existing.owner_role as string) : null,
    },
    to: { membershipId: toMember, role: toRole },
    changedByMembershipId,
    userId: context.userId,
  });
  if (typeof existing.lead_id === 'number' && !claimsForCaller) {
    await moveLeadOwner({ leadId: existing.lead_id, membershipId: toMember, context });
  }
  return updated;
}

/**
 * The clinical links whose reasons the caller may not read in a task ({@link
 * TASK_CLINICAL_REASON_READERS}); an internal call (no `can`) reads them all.
 */
export async function hiddenReasonLinks(
  can: ((code: string) => Promise<boolean>) | undefined,
): Promise<TaskClinicalLink[]> {
  if (!can) return [];
  const hidden: TaskClinicalLink[] = [];
  for (const [link, codes] of Object.entries(TASK_CLINICAL_REASON_READERS)) {
    if (!(await canAny({ can, codes }))) hidden.push(link as TaskClinicalLink);
  }
  return hidden;
}

/** Takes a rule's clinical reason out of a task the caller may read but its record's words not. */
function hideClinicalReason({
  output,
  hiddenLinks,
}: {
  output: Record<string, unknown>;
  hiddenLinks: readonly TaskClinicalLink[];
}): void {
  if (output.kind !== TASK_KIND.RULE || output.why === null) return;
  if (hiddenLinks.every((link) => output[link] === null)) return;
  output.why = null;
  output.is_why_hidden = true;
}

/**
 * Every read: the person's summary, the latest owner changes, the follow-up a resolve set — and a
 * clinical reason hidden from a caller who may not read it.
 */
async function decorateTasks(options: {
  outputs: Record<string, unknown>[];
  repository: TasksRepository;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { outputs, repository, context } = options;
  const contactIdOf = (output: Record<string, unknown>) =>
    (output.contact as { id: string } | null)?.id ?? null;
  const summaries = new Map(
    (
      await contactsRepository.findSummaries(
        [...new Set(outputs.flatMap((output) => contactIdOf(output) ?? []))],
        context.organizationId,
      )
    ).map((contact) => [contact.id, contact]),
  );
  const idsByPublicId = await resolveRecordIds({
    table: tasks,
    organizationId: context.organizationId,
    publicIds: outputs.map((output) => String(output.id)),
  });
  const changes = await repository.findOwnerChanges([...idsByPublicId.values()]);
  const next = nextTasks.get(context) ?? null;
  const hiddenLinks = await hiddenReasonLinks(context.can);
  for (const output of outputs) {
    hideClinicalReason({ output, hiddenLinks });
    const contact = summaries.get(contactIdOf(output) ?? '');
    output.contact = contact
      ? {
          id: contact.id,
          name: [contact.first_name, contact.last_name].filter(Boolean).join(' '),
          primary_phone: contact.primary_phone,
          preference_tags: contact.preference_tags ?? [],
        }
      : null;
    const id = idsByPublicId.get(String(output.id));
    output.owner_changes = (id === undefined ? [] : (changes.get(id) ?? [])).map(
      ({ task_id: _task, created_at, ...change }) => ({
        ...change,
        created_at: created_at.toISOString(),
      }),
    );
    output.next_task_id = next;
  }
}

/**
 * The task rules (launch ROUTE #138, routes-final 10.A): a task made by hand, its owner and record,
 * what is changed or deleted by hand, the snooze, the outcomes and their effects, the next step,
 * the reassign, and what a page reads.
 *
 * @remarks
 * - **Algorithm:** a create is `manual`, points at the person and at most one of their records —
 *   taking the record's person and branch (TK3, TK5) — and goes to a member who can work tasks and
 *   sees that branch, or a role queue (TK6, QA #171); a reassign and "What's next" check the owner
 *   the same way against the task's branch. A restored open task leaves an owner who can no longer
 *   own it. A rule task is never changed or deleted by hand (TK7, TK9). A snooze wants a future
 *   time. Resolve (TK7) takes an outcome the task offers ({@link TASK_RULE_OUTCOMES}, a task made
 *   by hand `done` or `no_answer` — D81 TASKS-M2): `no_answer` snoozes three hours; the rest close
 *   the task — `doing_well` logs a Better check-in, `unhappy` on a feedback task opens a call-back,
 *   `done` on a claim task claims the lead; "What's next" sets a follow-up. Reassign (TK8) writes an
 *   owner-change row and moves a lead task's lead. Moving a lead — the claim, a lead task's
 *   reassign — needs `lead:update` (TASKS-M3).
 * - **Failure modes:** `ValidationError` on `owner_membership_id`, `owner_role`, a record link,
 *   `snoozed_until`, `outcome` (not offered, or no patient file), `next.*`; `ForbiddenError`
 *   `missing_permission` (moving a lead without `lead:update`); `ConflictError` `rule_task`,
 *   `transition_not_allowed`.
 */
export function createTasksRules(repository: TasksRepository): BaseRecordRules {
  return {
    prepareCreate: async (values, context) => {
      values.kind = TASK_KIND.MANUAL;
      // The record first: its branch is the one the owner must see.
      await linkRecord({ values, repository });
      await assertOwner({
        repository,
        context,
        memberId: values.owner_membership_id,
        role: values.owner_role,
        branchId: (values.branch_id as number | null | undefined) ?? null,
      });
    },
    prepareUpdate: (_values, existing) => assertMadeByHand(existing),
    prepareRemove: (existing) => assertMadeByHand(existing),
    prepareTransition: (action, values) => {
      if (action !== 'snooze') return;
      if ((values.snoozed_until as Date).getTime() <= serverNow()) {
        throw fieldValidationError({
          field: 'snoozed_until',
          messageKey: 'errors:validation.taskSnoozeInPast',
        });
      }
    },
    actions: { resolve: resolveTask, reassign: reassignTask },
    holdBeforeAction: async (options) => {
      // The members before the task, as a sweep takes memberships before tasks (S1 review).
      await holdMembersOfAction({ repository, ...options });
      // A resolve writes a follow-up that points at the visit; a move locks the visit, then its tasks.
      await repository.holdAppointmentOf(options);
    },
    afterWrite: async (row, change) => {
      if (change.kind !== 'restore') return;
      // One already done stays where it was done, as in a move.
      if (!(TASK_OPEN_STATUS_VALUES as readonly unknown[]).includes(row.status)) return;
      if (typeof row.appointment_id === 'number') {
        const placed = await repository.placeAtAppointment({
          id: row.id,
          organizationId: row.organization_id,
          appointmentId: row.appointment_id,
          branchId: row.branch_id as number | null,
          ownerMembershipId: row.owner_membership_id as number | null,
        });
        Object.assign(row, placed);
      }
      // QA #171: an owner who left, is paused or lost the task's branch meanwhile does not get it back.
      if (row.owner_membership_id === null) return;
      const releases = await repository.releaseUnworkable({
        organizationId: row.organization_id,
        taskIds: [row.id],
      });
      const [released] = releases;
      if (released)
        Object.assign(row, { owner_membership_id: null, owner_role: released.queues[0] });
      await tellTaskReleases({ organizationId: row.organization_id, released: releases });
    },
    decorate: (outputs, context) => decorateTasks({ outputs, repository, context }),
  };
}
