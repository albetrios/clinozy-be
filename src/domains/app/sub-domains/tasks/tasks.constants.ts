import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { PATIENT_MEDICAL_DETAIL_READERS } from '@/domains/app/sub-domains/patients/patients.constants.js';
import { PROJECT_BRAND_NAME } from '@/shared/constants/project-identity.constants.js';

/** A task's kind (TK6): a rule's, a follow-up set on resolve, or one added by hand. */
export const TASK_KIND = {
  RULE: 'rule',
  FOLLOW_UP: 'follow_up',
  MANUAL: 'manual',
} as const;

/** Allowed values of `tasks.kind`. */
export const TASK_KIND_VALUES = [TASK_KIND.RULE, TASK_KIND.FOLLOW_UP, TASK_KIND.MANUAL] as const;

/** The kinds people make — the only ones changed or deleted by hand (TK7, TK9). */
export const TASK_HAND_KIND_VALUES = [TASK_KIND.FOLLOW_UP, TASK_KIND.MANUAL] as const;

/** The task rules (routes-final 10.A.10, + `medical_rep_visit` from 11, MD8) — each opens one task per record while its condition holds. */
export const TASK_RULE = {
  REPLY: 'reply',
  FAILED_MESSAGE: 'failed_message',
  FOLLOW_UP: 'follow_up',
  CLAIM: 'claim',
  CONFIRM: 'confirm',
  ARRIVE: 'arrive',
  REBOOK: 'rebook',
  FEEDBACK: 'feedback',
  AFTERCARE: 'aftercare',
  CALL_BACK: 'call_back',
  NEXT_VISIT: 'next_visit',
  GONE_QUIET: 'gone_quiet',
  PAYMENT_DUE: 'payment_due',
  SETTLE_BY: 'settle_by',
  MEDICAL_REP_VISIT: 'medical_rep_visit',
} as const;

/** Allowed values of `tasks.rule_key` and `task_rule_settings.rule_key`, in the Rules popover's order. */
export const TASK_RULE_VALUES = [
  TASK_RULE.REPLY,
  TASK_RULE.FAILED_MESSAGE,
  TASK_RULE.FOLLOW_UP,
  TASK_RULE.CLAIM,
  TASK_RULE.CONFIRM,
  TASK_RULE.ARRIVE,
  TASK_RULE.REBOOK,
  TASK_RULE.FEEDBACK,
  TASK_RULE.AFTERCARE,
  TASK_RULE.CALL_BACK,
  TASK_RULE.NEXT_VISIT,
  TASK_RULE.GONE_QUIET,
  TASK_RULE.PAYMENT_DUE,
  TASK_RULE.SETTLE_BY,
  TASK_RULE.MEDICAL_REP_VISIT,
] as const;

/** A task rule key. */
export type TaskRule = (typeof TASK_RULE_VALUES)[number];

/** The rules with a step the app can take itself ("Let the app handle", TK10). */
export const TASK_AUTOMATIC_RULE_VALUES = [
  TASK_RULE.CONFIRM,
  TASK_RULE.PAYMENT_DUE,
  TASK_RULE.FEEDBACK,
  TASK_RULE.GONE_QUIET,
] as const;

/** The role queues a task waits in when nobody owns it (TK6) — the preset roles' keys. */
export const TASK_OWNER_ROLE = {
  OWNER: 'owner',
  ADMIN: 'admin',
  DOCTOR: 'doctor',
  THERAPIST: 'therapist',
  FRONT_DESK: 'front_desk',
  COUNSELLOR: 'counsellor',
  PHARMACIST: 'pharmacist',
  ACCOUNTANT: 'accountant',
  MARKETING: 'marketing',
} as const;

/** Allowed values of `tasks.owner_role` and the owner-change roles. */
export const TASK_OWNER_ROLE_VALUES = [
  TASK_OWNER_ROLE.OWNER,
  TASK_OWNER_ROLE.ADMIN,
  TASK_OWNER_ROLE.DOCTOR,
  TASK_OWNER_ROLE.THERAPIST,
  TASK_OWNER_ROLE.FRONT_DESK,
  TASK_OWNER_ROLE.COUNSELLOR,
  TASK_OWNER_ROLE.PHARMACIST,
  TASK_OWNER_ROLE.ACCOUNTANT,
  TASK_OWNER_ROLE.MARKETING,
] as const;

/** A task's status (TK7). */
export const TASK_STATUS = {
  OPEN: 'open',
  SNOOZED: 'snoozed',
  DONE: 'done',
} as const;

/** Allowed values of `tasks.status`. */
export const TASK_STATUS_VALUES = [
  TASK_STATUS.OPEN,
  TASK_STATUS.SNOOZED,
  TASK_STATUS.DONE,
] as const;

/** The statuses a task can still be acted on in. */
export const TASK_OPEN_STATUS_VALUES = [TASK_STATUS.OPEN, TASK_STATUS.SNOOZED] as const;

/** The outcomes a task is resolved with — effect codes (TK7); the label is `result_text`. */
export const TASK_OUTCOME = {
  DONE: 'done',
  NO_ANSWER: 'no_answer',
  DOING_WELL: 'doing_well',
  LOG_CHECK_IN: 'log_check_in',
  HAPPY: 'happy',
  UNHAPPY: 'unhappy',
} as const;

/** Allowed values of `tasks.outcome`. */
export const TASK_OUTCOME_VALUES = [
  TASK_OUTCOME.DONE,
  TASK_OUTCOME.NO_ANSWER,
  TASK_OUTCOME.DOING_WELL,
  TASK_OUTCOME.LOG_CHECK_IN,
  TASK_OUTCOME.HAPPY,
  TASK_OUTCOME.UNHAPPY,
] as const;

/** A task outcome code. */
export type TaskOutcome = (typeof TASK_OUTCOME_VALUES)[number];

/**
 * The outcomes each rule's task offers (D81 TASKS-M2) — the design's choices as effect codes (a
 * choice that only snoozes, "Running late", is the snooze route): `no_answer` where the work is a
 * call that may go unanswered, the feedback and aftercare outcomes on their own rules only.
 */
export const TASK_RULE_OUTCOMES: Readonly<Record<TaskRule, readonly TaskOutcome[]>> = {
  [TASK_RULE.REPLY]: [TASK_OUTCOME.DONE],
  [TASK_RULE.FAILED_MESSAGE]: [TASK_OUTCOME.DONE],
  [TASK_RULE.FOLLOW_UP]: [TASK_OUTCOME.DONE, TASK_OUTCOME.NO_ANSWER],
  [TASK_RULE.CLAIM]: [TASK_OUTCOME.DONE],
  [TASK_RULE.CONFIRM]: [TASK_OUTCOME.DONE, TASK_OUTCOME.NO_ANSWER],
  [TASK_RULE.ARRIVE]: [TASK_OUTCOME.DONE],
  [TASK_RULE.REBOOK]: [TASK_OUTCOME.DONE],
  [TASK_RULE.FEEDBACK]: [TASK_OUTCOME.HAPPY, TASK_OUTCOME.UNHAPPY, TASK_OUTCOME.LOG_CHECK_IN],
  [TASK_RULE.AFTERCARE]: [
    TASK_OUTCOME.LOG_CHECK_IN,
    TASK_OUTCOME.DOING_WELL,
    TASK_OUTCOME.NO_ANSWER,
  ],
  [TASK_RULE.CALL_BACK]: [TASK_OUTCOME.DONE],
  [TASK_RULE.NEXT_VISIT]: [TASK_OUTCOME.DONE],
  [TASK_RULE.GONE_QUIET]: [TASK_OUTCOME.DONE],
  [TASK_RULE.PAYMENT_DUE]: [TASK_OUTCOME.DONE],
  [TASK_RULE.SETTLE_BY]: [TASK_OUTCOME.DONE],
  [TASK_RULE.MEDICAL_REP_VISIT]: [TASK_OUTCOME.DONE],
};

/** The outcomes a task made by hand offers — a `follow_up` or a `manual` one (D81 TASKS-M2). */
export const TASK_HAND_OUTCOME_VALUES: readonly TaskOutcome[] = [
  TASK_OUTCOME.DONE,
  TASK_OUTCOME.NO_ANSWER,
];

/**
 * The clinical records a task can be linked to — a check-in, a session — and who may read that
 * task's words: whoever reads the record itself (B1-1). Any task linked to one (a rule's, a
 * follow-up, one added by hand) hides its `why`, note, outcome and outcome words from everyone else,
 * whoever typed them (iteration 16 TR21), and refuses their change to a `why` they cannot read (TR23).
 */
export const TASK_CLINICAL_REASON_READERS = {
  patient_check_in_id: PATIENT_MEDICAL_DETAIL_READERS,
  patient_treatment_id: [...PATIENT_MEDICAL_DETAIL_READERS, APP_PERMISSIONS.PATIENT_TREATMENT_READ],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** The longest note a task keeps — the `tasks.note` column's length and the resolve body's limit. */
export const TASK_NOTE_MAX_LENGTH = 280;

/**
 * TR25: the line between an earlier note the resolving caller may not read and the note it adds —
 * both are kept, the earlier one first, so words the caller never saw are never replaced.
 */
export const TASK_NOTE_ATTEMPT_SEPARATOR = '\n— later attempt —\n';

/** A record link of {@link TASK_CLINICAL_REASON_READERS}. */
export type TaskClinicalLink = keyof typeof TASK_CLINICAL_REASON_READERS;

/** The outcomes that need the task's person to have a patient file (TK7). */
export const TASK_PATIENT_OUTCOME_VALUES = [
  TASK_OUTCOME.DOING_WELL,
  TASK_OUTCOME.LOG_CHECK_IN,
] as const;

/** A task's priority. */
export const TASK_PRIORITY_VALUES = ['low', 'normal', 'high'] as const;

/** The Tasks tabs (10.A.8 #1). */
export const TASK_TAB = {
  OPEN: 'open',
  SNOOZED: 'snoozed',
  DONE: 'done',
} as const;

/** Allowed values of the list's `tab`. */
export const TASK_TAB_VALUES = [TASK_TAB.OPEN, TASK_TAB.SNOOZED, TASK_TAB.DONE] as const;

/** The list's scope (TK3): my tasks and my roles' queues, or everyone's. */
export const TASK_SCOPE_VALUES = ['mine', 'everyone'] as const;

/** How long a `no_answer` snoozes the task (TK7). */
export const TASK_NO_ANSWER_SNOOZE_HOURS = 3;

/** How many owner changes a task answers with (10.A.6). */
export const TASK_OWNER_CHANGES_SHOWN = 5;

/** The label a task closed by the server carries ("Done by" and the brand name, TK4). */
export const TASK_DONE_BY_CLINOZY = `Done by ${PROJECT_BRAND_NAME}`;

/**
 * The words that open the timeline line a task closed by a person writes (LT25, QA #143) —
 * `Task done: <title> · <answer>`; a system entry, stored as written like every other one.
 */
export const TASK_DONE_ACTIVITY_LABEL = 'Task done';

/**
 * The records whose write can end a rule's condition, as a task's person or link reaches them —
 * the causes a person's answer may have saved (S3b review of QA #137).
 */
export const TASK_CAUSE_RECORD = {
  /** A message or call of the task's person (sent, resent, logged). */
  CONTACT_ACTIVITY: 'contact_activity',
  /** The visit the task points at (confirmed, checked in, marked no-show). */
  LINKED_APPOINTMENT: 'linked_appointment',
  /** Any visit of the task's person (a booking). */
  PERSON_APPOINTMENT: 'person_appointment',
  /** The person's patient file (its follow-up date). */
  PATIENT_FILE: 'patient_file',
  /** The lead the task points at (its status or follow-up). */
  LINKED_LEAD: 'linked_lead',
  /** A check-in of the person's patient file. */
  CHECK_IN: 'check_in',
  /** A review of the person's patient file. */
  REVIEW: 'review',
} as const;

/** A record kind of {@link TASK_CAUSE_RECORD}. */
export type TaskCauseRecord = (typeof TASK_CAUSE_RECORD)[keyof typeof TASK_CAUSE_RECORD];

/**
 * Per rule, the records whose write ends its condition, each with the author column it carries
 * (`created_by_user_id`, `updated_by_user_id`): a person's answer completes the rules' close of a
 * task only when the caller wrote one of them since the task opened (S3b review of QA #137). A rule
 * missing here has no record a person's answer saves — `call_back` (closed by a check-in or review
 * being corrected, not by the call), `payment_due`, `settle_by` and `medical_rep_visit` (closed by a
 * balance or a date that several writes move) — and keeps the time window alone.
 */
export const TASK_RULE_CAUSE_RECORDS: Readonly<
  Partial<Record<TaskRule, readonly TaskCauseRecord[]>>
> = {
  [TASK_RULE.REPLY]: [
    TASK_CAUSE_RECORD.CONTACT_ACTIVITY,
    TASK_CAUSE_RECORD.PERSON_APPOINTMENT,
    TASK_CAUSE_RECORD.LINKED_LEAD,
  ],
  [TASK_RULE.FAILED_MESSAGE]: [TASK_CAUSE_RECORD.CONTACT_ACTIVITY],
  [TASK_RULE.FOLLOW_UP]: [TASK_CAUSE_RECORD.LINKED_LEAD, TASK_CAUSE_RECORD.PERSON_APPOINTMENT],
  [TASK_RULE.CONFIRM]: [TASK_CAUSE_RECORD.LINKED_APPOINTMENT],
  [TASK_RULE.ARRIVE]: [TASK_CAUSE_RECORD.LINKED_APPOINTMENT],
  [TASK_RULE.REBOOK]: [TASK_CAUSE_RECORD.PERSON_APPOINTMENT],
  [TASK_RULE.NEXT_VISIT]: [TASK_CAUSE_RECORD.PERSON_APPOINTMENT, TASK_CAUSE_RECORD.PATIENT_FILE],
  [TASK_RULE.GONE_QUIET]: [TASK_CAUSE_RECORD.PERSON_APPOINTMENT],
  [TASK_RULE.FEEDBACK]: [
    TASK_CAUSE_RECORD.CHECK_IN,
    TASK_CAUSE_RECORD.REVIEW,
    TASK_CAUSE_RECORD.LINKED_APPOINTMENT,
  ],
  [TASK_RULE.AFTERCARE]: [TASK_CAUSE_RECORD.CHECK_IN],
};
