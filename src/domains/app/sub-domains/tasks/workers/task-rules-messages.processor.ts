import { rupees } from '@/shared/utils/validation/record-fields.util.js';
import { CONTACT_ACTIVITY_AUTOMATION_KIND } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.constants.js';
import {
  APPOINTMENT_REMINDER_STATUS,
  APPOINTMENT_STATUS,
} from '@/domains/app/sub-domains/appointments/appointments.constants.js';
import type {
  BookingMessageCandidate,
  ReceiptMessageCandidate,
  TaskRuleMessagesRepository,
} from '@/domains/app/sub-domains/tasks/task-rule-messages.repository.js';
import type {
  TaskRulesOrganization,
  TaskRulesRepository,
} from '@/domains/app/sub-domains/tasks/task-rules.repository.js';

/**
 * WC-6: the day-before reminder — asks for a "Yes" only while the booking is unconfirmed.
 *
 * @remarks
 * - **Notes:** English text (D78), as TK10's messages are.
 */
export function bookingReminderBody(booking: BookingMessageCandidate): string {
  const ask =
    booking.status === APPOINTMENT_STATUS.CONFIRMED ? 'See you then!' : 'Reply YES to confirm.';
  return `Hi ${booking.firstName}, a reminder of your visit at ${booking.branchName} tomorrow, ${booking.visitDate} at ${booking.visitTime}. ${ask}`;
}

/**
 * WC-5: the confirm request right after booking.
 *
 * @remarks
 * - **Notes:** a "Yes" reply confirms the booking (WC-8).
 */
export function bookingConfirmBody(booking: BookingMessageCandidate): string {
  return `Hi ${booking.firstName}, your visit at ${booking.branchName} is booked for ${booking.visitDate} at ${booking.visitTime}. Reply YES to confirm.`;
}

/**
 * WC-9: the receipt — what was received, its invoice when it has one, the day it was paid; a
 * pending credit used on the bill is named as a credit used, never as money received (#210).
 *
 * @remarks
 * - **Algorithm:** no credit — "we have received ₹X"; all credit — "your credit of ₹Y was used
 *   for invoice …"; both — "we have received ₹X and your credit of ₹Y was used for invoice …".
 * - **Notes:** the amounts as the stream shows money (`₹1,500.00`).
 */
export function receiptBody(receipt: ReceiptMessageCandidate): string {
  const { firstName, amount, creditAmount, invoiceNumber, paidOn } = receipt;
  const thanks = `on ${paidOn}. Thank you!`;
  const against = invoiceNumber === null ? '' : ` for invoice ${invoiceNumber}`;
  if (creditAmount <= 0) {
    return `Hi ${firstName}, we have received ${rupees(amount)}${against} ${thanks}`;
  }
  const credit = `your credit of ${rupees(creditAmount)} was used`;
  if (amount <= 0) {
    return `Hi ${firstName}, ${credit}${against} ${thanks}`;
  }
  return `Hi ${firstName}, we have received ${rupees(amount)} and ${credit}${against} ${thanks}`;
}

/**
 * A booking message the run is about to queue: the booking as read, and whether it is the reminder.
 *
 * @remarks
 * - **Notes:** the booking is what the run read — {@link queueBookingMessages} checks it again
 *   under the booking's row lock before writing (bug 104).
 */
export interface BookingMessagePlan {
  booking: BookingMessageCandidate;
  reminder: boolean;
}

/**
 * Queues the booking messages of a run (WC-5, WC-6): for each booking read, the confirm request or
 * the day-before reminder on the person's stream. Answers how many it queued.
 *
 * @remarks
 * - **Algorithm:** first claims every booking ({@link TaskRulesRepository.claimBookingMessage} —
 *   its row lock, then the booking still live, in the status the text was written for and at the
 *   same slot, and its `reminder_status` still what the run read, moved to `reminder_queued` or
 *   `confirm_requested`); a booking that changed since the run read it is skipped — the next run
 *   writes the right message (bug 104). Then writes one message per claimed booking. Claiming all
 *   first keeps the lock order of a booking write — the booking's row before the contact's and the
 *   lead's — so a move, cancel or delete saved at the same moment cannot deadlock with the run.
 * - **Failure modes:** a database error rolls the run back and propagates (BullMQ retries).
 */
export async function queueBookingMessages(options: {
  repository: TaskRulesRepository;
  organizationId: number;
  plans: readonly BookingMessagePlan[];
}): Promise<number> {
  const { repository, organizationId } = options;
  const claimed: BookingMessagePlan[] = [];
  for (const plan of options.plans) {
    const { booking, reminder } = plan;
    const isClaimed = await repository.claimBookingMessage({
      appointmentId: booking.appointmentId,
      slot: booking.slot,
      // The reminder's text depends on the status it read (confirmed or not)
      statuses: reminder ? [booking.status] : [APPOINTMENT_STATUS.SCHEDULED],
      from: reminder
        ? [APPOINTMENT_REMINDER_STATUS.NOT_SENT, APPOINTMENT_REMINDER_STATUS.CONFIRM_REQUESTED]
        : [APPOINTMENT_REMINDER_STATUS.NOT_SENT],
      to: reminder
        ? APPOINTMENT_REMINDER_STATUS.REMINDER_QUEUED
        : APPOINTMENT_REMINDER_STATUS.CONFIRM_REQUESTED,
    });
    if (isClaimed) claimed.push(plan);
  }
  for (const { booking, reminder } of claimed) {
    await repository.queueClinozyMessage({
      organizationId,
      contactId: booking.contactId,
      body: reminder ? bookingReminderBody(booking) : bookingConfirmBody(booking),
      link: { appointment_id: booking.appointmentId },
      automationKind: reminder
        ? CONTACT_ACTIVITY_AUTOMATION_KIND.BOOKING_REMINDER
        : CONTACT_ACTIVITY_AUTOMATION_KIND.BOOKING_CONFIRM,
      isNotice: true,
    });
  }
  return claimed.length;
}

/**
 * The messages the app queues in an organization's rules run (launch D78): the day-before
 * reminders (WC-6), the confirm requests (WC-5) and the receipts (WC-9) — each a queued WhatsApp
 * notice on the person's stream, linked to its booking or payment, waiting in the outbox for the
 * messaging service.
 * Answers how many it queued.
 *
 * @remarks
 * - **Algorithm:** reminders go first, so a booking due both a confirm request and its reminder in one run gets the
 *   reminder alone (it asks for the "Yes" too). Each booking message is claimed on its booking
 *   first ({@link queueBookingMessages}), which moves the booking's `reminder_status`
 *   (`reminder_queued`, `confirm_requested`) in the same transaction.
 * - **Failure modes:** a database error rolls the run back and propagates (BullMQ retries).
 * - **Side effects:** `contact_activities` inserts, `contacts.last_activity_at`,
 *   `appointments.reminder_status`.
 */
export async function queueClinozyMessages(options: {
  repository: TaskRulesRepository;
  messages: TaskRuleMessagesRepository;
  organization: TaskRulesOrganization;
}): Promise<number> {
  const { repository, messages, organization } = options;
  const scope = { organizationId: organization.id, timeZone: organization.timeZone };
  const reminders = await messages.findReminderCandidates({
    ...scope,
    reminderHour: organization.reminderHour,
  });
  let queuedCount = await queueBookingMessages({
    repository,
    organizationId: organization.id,
    plans: reminders.map((booking) => ({ booking, reminder: true })),
  });
  const confirms = await messages.findConfirmRequestCandidates(scope);
  queuedCount += await queueBookingMessages({
    repository,
    organizationId: organization.id,
    plans: confirms.map((booking) => ({ booking, reminder: false })),
  });
  for (const receipt of await messages.findReceiptCandidates(scope)) {
    await repository.queueClinozyMessage({
      organizationId: organization.id,
      contactId: receipt.contactId,
      body: receiptBody(receipt),
      link: { payment_id: receipt.paymentId },
      automationKind: CONTACT_ACTIVITY_AUTOMATION_KIND.PAYMENT_RECEIPT,
      isNotice: true,
    });
    queuedCount += 1;
  }
  return queuedCount;
}
