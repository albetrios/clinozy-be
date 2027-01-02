import { toText } from '@/shared/utils/validation/record-fields.util.js';
import {
  type BaseRecordRow,
  findMembershipIdOfUser,
  resolveRecordIds,
} from '@/domains/app/base-record.repository.js';
import { requireConfirmedUploads } from '@/domains/app/base-record.service.js';
import type { BaseRecordRules, BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { APP_PERMISSIONS, canAny } from '@/domains/app/app.permissions.js';
import { ContactsRepository } from '@/domains/app/sub-domains/contacts/contacts.repository.js';
import { contacts } from '@/domains/app/sub-domains/contacts/contacts.schema.js';
import { ContactMessageTemplatesRepository } from '@/domains/app/sub-domains/contacts/contact-message-templates/contact-message-templates.repository.js';
import { LEAD_INTEREST_LABELS } from '@/domains/app/sub-domains/leads/leads.constants.js';
import { PATIENT_MEDICAL_DETAIL_READERS } from '@/domains/app/sub-domains/patients/patients.constants.js';
import { LeadsRepository } from '@/domains/app/sub-domains/leads/leads.repository.js';
import { requestTaskRulesRun } from '@/domains/app/sub-domains/tasks/queues/task-rules.queue.js';
import { runEnqueueAfterCommit } from '@/core/events/event-bus.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import {
  APPOINTMENT_REMINDER_STATUS,
  APPOINTMENT_STATUS,
} from '@/domains/app/sub-domains/appointments/appointments.constants.js';
import {
  CONTACT_ACTIVITY_BODY_MAX,
  CONTACT_ACTIVITY_BOOKING_AUTOMATION_KINDS,
  CONTACT_ACTIVITY_DELIVERY_STATUS,
  CONTACT_ACTIVITY_DIRECTION,
  CONTACT_ACTIVITY_MESSAGE_TYPE_VALUES,
  CONTACT_ACTIVITY_PLACEHOLDER,
  CONTACT_ACTIVITY_REMINDER_STOPPED_REASON,
  CONTACT_ACTIVITY_RESEND_REPLACED_REASON,
  CONTACT_ACTIVITY_RESEND_STOPPED_REASON,
  CONTACT_ACTIVITY_TYPE,
  type ContactActivityLinkColumn,
} from './contact-activities.constants.js';
import type {
  ContactActivitiesRepository,
  ContactActivityResendFacts,
} from './contact-activities.repository.js';
import { validateContactMessageBatch } from './contact-activities.validator.js';

/**
 * The read gate of each record link today (M10, D63) — an entry linked to one the caller cannot
 * read is hidden; a list means any one of its codes (a check-in's entry carries how the patient is
 * doing — the medical-detail readers only, B1-1).
 */
const LINK_READ_PERMISSIONS: Readonly<
  Record<ContactActivityLinkColumn, string | readonly string[]>
> = {
  appointment_id: APP_PERMISSIONS.APPOINTMENT_READ,
  invoice_id: APP_PERMISSIONS.PAYMENT_READ,
  payment_id: APP_PERMISSIONS.PAYMENT_READ,
  patient_prescription_id: APP_PERMISSIONS.PATIENT_PRESCRIPTION_READ,
  patient_offering_id: APP_PERMISSIONS.PATIENT_READ,
  patient_review_id: APP_PERMISSIONS.PATIENT_READ,
  patient_check_in_id: PATIENT_MEDICAL_DETAIL_READERS,
  task_id: APP_PERMISSIONS.TASK_READ,
  patient_treatment_id: APP_PERMISSIONS.PATIENT_TREATMENT_READ,
  patient_clinical_note_id: APP_PERMISSIONS.PATIENT_CLINICAL_RECORD_READ,
  patient_image_id: APP_PERMISSIONS.PATIENT_CLINICAL_RECORD_READ,
  patient_report_id: APP_PERMISSIONS.PATIENT_CLINICAL_RECORD_READ,
};

/** The channel a sent entry leaves on its contact (CT4, D65): its own type, or `call` for a call. */
function channelOf(type: string): string | null {
  if ((CONTACT_ACTIVITY_MESSAGE_TYPE_VALUES as readonly string[]).includes(type)) return type;
  return type === CONTACT_ACTIVITY_TYPE.CALL_LOG ? 'call' : null;
}

/** Every {@link CONTACT_ACTIVITY_PLACEHOLDER} a message may hold, matched in one pass. */
const PLACEHOLDER_PATTERN = new RegExp(Object.values(CONTACT_ACTIVITY_PLACEHOLDER).join('|'), 'g');

/**
 * Fills a message's placeholders for one contact (M9, D64): `<first>` with the first name,
 * `<interest>` with the label of the open lead's first interest (empty without one) — 400 on
 * `body` when the filled text runs over 1000. One pass with a replacer function, so a name is sent
 * as written: `$&` in it is not a replacement pattern and `<interest>` in it is not filled.
 */
function fillPlaceholders({
  body,
  contact,
  interest,
}: {
  body: string;
  contact: BaseRecordRow | null;
  interest: string | null;
}): string {
  const interestLabel =
    interest === null
      ? ''
      : (LEAD_INTEREST_LABELS[interest as keyof typeof LEAD_INTEREST_LABELS] ?? interest);
  const values: Readonly<Record<string, string>> = {
    [CONTACT_ACTIVITY_PLACEHOLDER.FIRST_NAME]: toText(contact?.first_name),
    [CONTACT_ACTIVITY_PLACEHOLDER.INTEREST]: interestLabel,
  };
  const filled = body.replace(PLACEHOLDER_PATTERN, (placeholder) => values[placeholder] ?? '');
  if (filled.length > CONTACT_ACTIVITY_BODY_MAX) {
    throw fieldValidationError({
      field: 'body',
      messageKey: 'errors:validation.contactActivityBodyTooLong',
    });
  }
  return filled;
}

/**
 * After the write commits, asks for the organization's task rules run (D81 T7, WC-48) — a message
 * or a call moves the contact's last sent / received time, so the `reply` and `failed_message`
 * tasks open or close at once rather than at the next sweep; never fails the write.
 */
async function scheduleTaskRules(context: BaseRecordWriteContext): Promise<void> {
  const { organizationPublicId } = context.scope;
  await runEnqueueAfterCommit(() => requestTaskRulesRun(organizationPublicId));
}

/** M9's batch check: every contact named is a live one of the organization — 400 naming the rest. */
function assertBatchContacts({
  publicIds,
  found,
}: {
  publicIds: readonly string[];
  found: ReadonlyMap<string, number>;
}): void {
  const missing = publicIds.filter((publicId) => !found.has(publicId));
  if (missing.length > 0) {
    throw fieldValidationError({
      field: 'contact_ids',
      messageKey: 'errors:validation.recordReferenceNotFound',
      messageParams: { id: missing.join(', '), label: 'contact' },
    });
  }
}

/** The visit statuses a booking message still speaks for — still to come, as booked. */
const BOOKING_MESSAGE_LIVE_STATUSES: ReadonlySet<unknown> = new Set([
  APPOINTMENT_STATUS.SCHEDULED,
  APPOINTMENT_STATUS.CONFIRMED,
]);

/** The 409 of a refused resend (bug 104): its reason and the message that explains it. */
const RESEND_REFUSALS = {
  [CONTACT_ACTIVITY_RESEND_STOPPED_REASON]: 'errors:contactActivityMessageStopped',
  [CONTACT_ACTIVITY_RESEND_REPLACED_REASON]: 'errors:contactActivityMessageReplaced',
} as const;

/** Why a failed entry may not be queued again (bug 104). */
type ResendRefusal = keyof typeof RESEND_REFUSALS;

/**
 * Bug 104: why a failed entry may not be queued again, or `null` when it may — the one rule behind
 * the resend's 409 and every entry's `can_resend`.
 *
 * - `message_stopped`: the app stopped it (`failure_reason` `reminder_stopped` — WC-7, also one
 *   stopped before this rule existed), or it is a booking message that no longer speaks for its
 *   visit: the visit removed or gone, not scheduled or confirmed (cancelled, missed, checked in …),
 *   its start no longer ahead, or its messages started over by a move, reinstate or restore
 *   (`reminder_status` `not_sent` — no message speaks for the visit until the rules run writes one).
 * - `message_replaced`: a newer booking message of the same visit was written (the day-before
 *   reminder after the confirm, the new time's confirm after a move).
 */
function resendRefusalOf(facts: ContactActivityResendFacts): ResendRefusal | null {
  if (facts.failure_reason === CONTACT_ACTIVITY_REMINDER_STOPPED_REASON) {
    return CONTACT_ACTIVITY_RESEND_STOPPED_REASON;
  }
  const isBookingMessage =
    (CONTACT_ACTIVITY_BOOKING_AUTOMATION_KINDS as readonly unknown[]).includes(
      facts.automation_kind,
    ) && facts.appointment_id !== null;
  if (!isBookingMessage) return null;
  const { visit } = facts;
  const speaksForVisit =
    visit !== null &&
    visit.deleted_at === null &&
    BOOKING_MESSAGE_LIVE_STATUSES.has(visit.status) &&
    visit.reminder_status !== APPOINTMENT_REMINDER_STATUS.NOT_SENT &&
    visit.starts_in_future;
  if (!speaksForVisit) return CONTACT_ACTIVITY_RESEND_STOPPED_REASON;
  return facts.replaced ? CONTACT_ACTIVITY_RESEND_REPLACED_REASON : null;
}

/**
 * The resend's check of {@link resendRefusalOf}, inside its transaction: the visit is read with a
 * share lock after the entry's row lock, and whether a newer booking message exists as its own
 * statement after that lock — every write that changes these facts updates the visit row, so a
 * cancel saved at the same moment either waits and then stops the queued message, or is seen here.
 * 409 with the refusal's reason.
 */
async function assertResendable({
  repository,
  existing,
  context,
}: {
  repository: ContactActivitiesRepository;
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const isBookingMessage = (
    CONTACT_ACTIVITY_BOOKING_AUTOMATION_KINDS as readonly unknown[]
  ).includes(existing.automation_kind);
  // Only a booking message's visit is read (and held) — the rule looks at no other link.
  const appointmentId =
    isBookingMessage && typeof existing.appointment_id === 'number'
      ? existing.appointment_id
      : null;
  const visit =
    appointmentId === null
      ? null
      : await repository.findBookingStateForResend({
          organizationId: context.organizationId,
          appointmentId,
        });
  const replaced =
    appointmentId === null
      ? false
      : await repository.hasNewerBookingMessage({
          appointmentId,
          contactActivityId: Number(existing.id),
        });
  const refusal = resendRefusalOf({
    failure_reason: (existing.failure_reason as string | null) ?? null,
    automation_kind: (existing.automation_kind as string | null) ?? null,
    appointment_id: appointmentId,
    visit,
    replaced,
  });
  if (refusal !== null) throw new ConflictError(RESEND_REFUSALS[refusal]).withReason(refusal);
}

/**
 * `can_resend` on each entry of a read (bug 104): a failed entry {@link resendRefusalOf} lets
 * through — read in one batch for the page, without locks (advisory: the resend decides again).
 */
async function markResendable({
  repository,
  outputs,
  context,
}: {
  repository: ContactActivitiesRepository;
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const failed = outputs
    .filter((output) => output.delivery_status === CONTACT_ACTIVITY_DELIVERY_STATUS.FAILED)
    .map((output) => String(output.id));
  const facts = await repository.findResendFacts({
    organizationId: context.organizationId,
    publicIds: failed,
  });
  for (const output of outputs) {
    const entry = facts.get(String(output.id));
    output.can_resend =
      output.delivery_status === CONTACT_ACTIVITY_DELIVERY_STATUS.FAILED &&
      entry !== undefined &&
      resendRefusalOf(entry) === null;
  }
}

/** WC-16 (D79): whoever wrote the entry worked the person — involved in their open lead. */
async function involveAuthor({
  leads,
  row,
  context,
}: {
  leads: LeadsRepository;
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (typeof row.author_membership_id !== 'number') return;
  await leads.involveInOpenLead({
    organizationId: context.organizationId,
    contactId: row.contact_id as number,
    membershipId: row.author_membership_id,
    userId: context.userId,
  });
}

/**
 * The contact activity rules (launch ROUTE #130, routes-final 4.C): what every entry checks and
 * writes, whichever route makes it (M6, M7, M9, M10).
 *
 * @remarks
 * - **Algorithm:** a sent message, a call the team made or received, and a note carry the caller as
 *   author — a received entry and a system entry none. A template must be of the entry's type, every
 *   attachment a confirmed upload of the organization (the upload port), the answered entry one of
 *   the same contact. A message's `<first>` / `<interest>` are filled for its contact (the open
 *   lead's first interest). In the entry's transaction the contact's last activity, last sent /
 *   received time and default channel move (`recordActivity`), and a sent line moves the open lead
 *   from `new` to `contacted`. Reads hide an entry linked to a record the caller cannot read (M10).
 *   `message-batches` writes one queued message per contact the same way. A queued message waits
 *   in the outbox for the messaging service; a message or a call (written, batched or resent) asks
 *   for the task rules run, so a reply closes its `reply` task at once (D81 T7, WC-48).
 *   A resend never queues a message the app stopped: one stopped by its visit's cancel, no-show, move
 *   or delete, or a booking message that no longer speaks for its visit — the visit gone or not to
 *   come, its messages started over, or a newer booking message written (bug 104).
 * - **Failure modes:** `ValidationError` (400) on `contact_message_template_id`, `attachment_keys`,
 *   `reply_to_contact_activity_id`, `body` (over 1000 once filled) or `contact_ids`;
 *   `ConflictError` (409 `message_stopped`) for the resend of a stopped message.
 */
export function createContactActivitiesRules(
  repository: ContactActivitiesRepository,
): BaseRecordRules {
  const contactsRepository = new ContactsRepository();
  const templatesRepository = new ContactMessageTemplatesRepository();
  const leadsRepository = new LeadsRepository();

  /** Checks an entry's references and fills what the server owns, before the insert. */
  const prepareEntry = async ({
    values,
    context,
  }: {
    values: Record<string, unknown>;
    context: BaseRecordWriteContext;
  }): Promise<void> => {
    const type = String(values.type);
    const isServerOrReceived =
      type === CONTACT_ACTIVITY_TYPE.SYSTEM ||
      values.direction === CONTACT_ACTIVITY_DIRECTION.RECEIVED;
    values.author_membership_id = isServerOrReceived
      ? null
      : await findMembershipIdOfUser({
          organizationId: context.organizationId,
          userId: context.userId,
        });
    if (typeof values.contact_message_template_id === 'number') {
      const template = await templatesRepository.findById(values.contact_message_template_id);
      if (template?.type !== type) {
        throw fieldValidationError({
          field: 'contact_message_template_id',
          messageKey: 'errors:validation.contactActivityTemplateType',
        });
      }
    }
    await requireConfirmedUploads({
      fileKeys: values.attachment_keys as string[] | undefined,
      field: 'attachment_keys',
      context,
    });
    if (typeof values.reply_to_contact_activity_id === 'number') {
      const answered = await repository.findById(values.reply_to_contact_activity_id);
      if (answered?.contact_id !== values.contact_id) {
        throw fieldValidationError({
          field: 'reply_to_contact_activity_id',
          messageKey: 'errors:validation.contactActivityReplyOtherContact',
        });
      }
    }
    if ((CONTACT_ACTIVITY_MESSAGE_TYPE_VALUES as readonly string[]).includes(type)) {
      const contactId = values.contact_id as number;
      values.body = fillPlaceholders({
        body: String(values.body),
        contact: await contactsRepository.findById(contactId),
        interest: await leadsRepository.findOpenLeadInterest(contactId),
      });
    }
  };

  /**
   * The contact's activity times and channel, in the entry's transaction (CT10, M7) — and a sent
   * line (a message, or a call the team made) moves its open lead from `new` to `contacted`
   * (5.10, D40 P21).
   */
  const touchContact = async (entry: BaseRecordRow): Promise<void> => {
    const direction = (entry.direction as string | null) ?? null;
    const contactId = entry.contact_id as number;
    await contactsRepository.recordActivity({
      contactId,
      occurredAt: entry.occurred_at as Date,
      direction,
      channel: direction === CONTACT_ACTIVITY_DIRECTION.SENT ? channelOf(String(entry.type)) : null,
    });
    if (direction === CONTACT_ACTIVITY_DIRECTION.SENT)
      await leadsRepository.markContacted(contactId);
  };

  return {
    readScope: async (can) => {
      const scope: Record<string, readonly unknown[]> = {};
      for (const [column, codes] of Object.entries(LINK_READ_PERMISSIONS)) {
        if (!(await canAny({ can, codes }))) scope[column] = [null];
      }
      // A private-album photo's entry (P23, PC16)
      if (!(await can(APP_PERMISSIONS.PATIENT_PRIVATE_ALBUM_READ)))
        scope.is_private_photo = [false];
      return scope;
    },
    prepareCreate: (values, context) => prepareEntry({ values, context }),
    prepareTransition: async (action, _values, existing, context) => {
      if (action === 'resend') await assertResendable({ repository, existing, context });
    },
    decorate: (outputs, context) => markResendable({ repository, outputs, context }),
    afterWrite: async (row, change, context) => {
      if (change.kind === 'create') {
        await touchContact(row);
        await involveAuthor({ leads: leadsRepository, row, context });
      }
      // A message or a call — written, or resent — may open or close a task (D81 T7).
      const movesTasks = change.kind === 'create' || change.kind === 'transition';
      if (movesTasks && typeof row.direction === 'string') await scheduleTaskRules(context);
    },
    collectionActions: {
      'message-batches': async ({ input, context, present, resolveReferences }) => {
        const batch = validateContactMessageBatch(input);
        const contactIds = await resolveRecordIds({
          table: contacts,
          organizationId: context.organizationId,
          publicIds: batch.contact_ids,
        });
        assertBatchContacts({ publicIds: batch.contact_ids, found: contactIds });
        const shared: Record<string, unknown> = {
          contact_message_template_id: batch.contact_message_template_id,
        };
        await resolveReferences(shared);
        const entries: BaseRecordRow[] = [];
        for (const publicId of batch.contact_ids) {
          const values: Record<string, unknown> = {
            contact_id: contactIds.get(publicId),
            type: batch.type,
            direction: CONTACT_ACTIVITY_DIRECTION.SENT,
            delivery_status: CONTACT_ACTIVITY_DELIVERY_STATUS.QUEUED,
            body: batch.body,
            contact_message_template_id: shared.contact_message_template_id ?? null,
          };
          await prepareEntry({ values, context });
          const entry = await repository.insert({
            ...values,
            organization_id: context.organizationId,
            created_by_user_id: context.userId,
            updated_by_user_id: context.userId,
          });
          await touchContact(entry);
          entries.push(entry);
        }
        await scheduleTaskRules(context);
        return present(entries);
      },
    },
  };
}
