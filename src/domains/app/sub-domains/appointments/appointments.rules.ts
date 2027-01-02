import {
  type BaseRecordRow,
  findActiveMembershipIds,
  findBranchBookingHours,
  findMembershipIdOfUser,
  findMembershipWorkingHours,
  isInactiveMember,
} from '@/domains/app/base-record.repository.js';
import type {
  BaseRecordChange,
  BaseRecordCollectionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import { BranchHolidaysRepository } from '@/domains/app/sub-domains/branches/branch-holidays/branch-holidays.repository.js';
import { BranchMembersRepository } from '@/domains/app/sub-domains/branches/branch-members/branch-members.repository.js';
import { BranchMachinesRepository } from '@/domains/app/sub-domains/branches/branch-machines/branch-machines.repository.js';
import { BranchRoomsRepository } from '@/domains/app/sub-domains/branches/branch-rooms/branch-rooms.repository.js';
import { ContactsRepository } from '@/domains/app/sub-domains/contacts/contacts.repository.js';
import { ContactActivitiesRepository } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.repository.js';
import { CONTACT_ACTIVITY_TYPE } from '@/domains/app/sub-domains/contacts/contact-activities/contact-activities.constants.js';
import { ContactMembersRepository } from '@/domains/app/sub-domains/contacts/contact-members/contact-members.repository.js';
import { LEAD_STATUS } from '@/domains/app/sub-domains/leads/leads.constants.js';
import { LeadsRepository } from '@/domains/app/sub-domains/leads/leads.repository.js';
import { OfferingsRepository } from '@/domains/app/sub-domains/offerings/offerings.repository.js';
import {
  findOfferingSaleRefusal,
  type OfferingSaleRefusal,
} from '@/domains/app/sub-domains/offerings/offerings.sale.js';
import { PatientOfferingsRepository } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.repository.js';
import { PatientsRepository } from '@/domains/app/sub-domains/patients/patients.repository.js';
import { TasksRepository } from '@/domains/app/sub-domains/tasks/tasks.repository.js';
import { requestTaskRulesRun } from '@/domains/app/sub-domains/tasks/queues/task-rules.queue.js';
import { runEnqueueAfterCommit } from '@/core/events/event-bus.js';
import { ConflictError, fieldValidationError, NotFoundError } from '@/shared/errors/index.js';
import {
  addDaysToCalendarDate,
  calendarDateInTimeZone,
  clockTimeInTimeZone,
  clockTimeOfMinutes,
  daysBetweenCalendarDates,
  instantInTimeZone,
  minutesOfClockTime,
  splitRecordIds,
  toHourMinute,
  weekdayOfCalendarDate,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  APPOINTMENT_BOOKING_MESSAGES_RESET,
  APPOINTMENT_DAILY_COUNTS_MAX_DAYS,
  APPOINTMENT_DEFAULT_DURATION,
  APPOINTMENT_DURATION_STEP,
  APPOINTMENT_MOVABLE_STATUS_VALUES,
  APPOINTMENT_REMINDER_STATUS,
  APPOINTMENT_STATUS,
  APPOINTMENT_STATUS_VALUES,
  APPOINTMENT_VISIT_STAGE_VALUES,
} from './appointments.constants.js';
import type { AppointmentsRepository } from './appointments.repository.js';
import { serverDate } from '@/shared/utils/infrastructure/server-clock.util.js';

/** The fields that place an appointment — a change to any of them re-checks the slot. */
const SLOT_FIELDS = [
  'branch_id',
  'appointment_date',
  'start_time',
  'duration_minutes',
  'doctor_membership_id',
  'branch_room_id',
  'branch_machine_id',
] as const;
/**
 * The placing fields whose change is a move: when and where the person is expected. Their
 * confirmation and messages name both, so another branch at the same hour is one too (LS17).
 */
const MOVE_FIELDS = ['branch_id', 'appointment_date', 'start_time'] as const;
/** The grid slots start on by default (minutes). */
const DEFAULT_SLOT_STEP_MINUTES = 15;
/** The activity line a check-in leaves when it moves the lead (6.10). */
const CHECK_IN_ACTIVITY_BODY = 'Moved to Clinic visited at check-in';
/** The activity line a check-in leaves when it wins back a closed lead (K-WB, AF2). */
const WIN_BACK_ACTIVITY_BODY = 'Won back: moved to Clinic visited at check-in';
/** The activity line a booking leaves when it moves the lead to `appointment_scheduled` (L11). */
const LEAD_BOOKED_ACTIVITY_BODY = 'Moved to Booked: an appointment was booked';
/** The activity line the end of the last booking leaves, by what ended it (L11). */
const LEAD_BOOKING_ENDED_ACTIVITY_BODIES: Readonly<Record<string, string>> = {
  cancel: 'Moved back to Follow-up: the appointment was cancelled',
  'no-show': 'Moved back to Follow-up: they did not come to the appointment',
  delete: 'Moved back to Follow-up: the appointment was removed',
};
/** The activity line when no booking is left for any other reason. */
const LEAD_BOOKING_ENDED_ACTIVITY_BODY = 'Moved back to Follow-up: no appointment is booked';

const branchHolidaysRepository = new BranchHolidaysRepository();
const branchRoomsRepository = new BranchRoomsRepository();
const branchMembersRepository = new BranchMembersRepository();
const branchMachinesRepository = new BranchMachinesRepository();
const contactsRepository = new ContactsRepository();
const contactActivitiesRepository = new ContactActivitiesRepository();
const contactMembersRepository = new ContactMembersRepository();
const leadsRepository = new LeadsRepository();
const offeringsRepository = new OfferingsRepository();
const patientOfferingsRepository = new PatientOfferingsRepository();
const patientsRepository = new PatientsRepository();
const tasksRepository = new TasksRepository();

/** Where and when one booking sits, in internal ids and minutes since midnight. */
interface Booking {
  organizationId: number;
  branchId: number;
  date: string;
  startMinutes: number;
  durationMinutes: number;
  doctorMembershipId: number | null;
}

/** Why a day (or a time) takes no bookings — the `slot_closed` reason (6.9) — with a holiday's label. */
interface DayClosure {
  reason: 'branch_inactive' | 'closed_day' | 'holiday' | 'doctor_off' | 'doctor_inactive';
  label: string | null;
}

/** The hours a booking must fit: the branch's, and the doctor's when one is named (A4). */
interface BookingWindow {
  closure: DayClosure | null;
  opensAt: number;
  closesAt: number;
  doctorStartsAt: number | null;
  doctorEndsAt: number | null;
}

/** The organization's "now": its time zone, its date and its minutes since midnight. */
async function organizationNow(
  context: BaseRecordWriteContext,
): Promise<{ timeZone: string; today: string; nowMinutes: number }> {
  const { timezone: timeZone } = await context.ports.organizationSettings(context.scope);
  return {
    timeZone,
    today: calendarDateInTimeZone({ timeZone }),
    nowMinutes: minutesOfClockTime(clockTimeInTimeZone({ timeZone })),
  };
}

/** A reference column's internal id, or null. */
function idOf(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

/** The booking a write's values (over the existing row's) describe. */
function bookingOf(options: {
  organizationId: number;
  values: Record<string, unknown>;
  existing?: BaseRecordRow;
}): Booking {
  const merged: Record<string, unknown> = { ...options.existing, ...options.values };
  return {
    organizationId: options.organizationId,
    branchId: Number(merged.branch_id),
    date: String(merged.appointment_date),
    startMinutes: minutesOfClockTime(String(merged.start_time)),
    durationMinutes: Number(merged.duration_minutes ?? APPOINTMENT_DEFAULT_DURATION),
    doctorMembershipId: idOf(merged.doctor_membership_id),
  };
}

/** Each closed-day reason's plain message — never the reason's code word (bug 118). */
const SLOT_CLOSED_MESSAGES: Readonly<Record<DayClosure['reason'], string>> = {
  branch_inactive: 'errors:slotClosedBranchInactive',
  closed_day: 'errors:slotClosedDay',
  holiday: 'errors:slotClosedHoliday',
  doctor_off: 'errors:slotClosedDoctorOff',
  doctor_inactive: 'errors:slotClosedDoctorInactive',
};

/** The 409 a closed day answers with (6.9): `slot_closed`, in words for the reason (a holiday by its label). */
function slotClosedError(closure: DayClosure): ConflictError {
  return new ConflictError(SLOT_CLOSED_MESSAGES[closure.reason], {
    label: closure.label ?? '',
  }).withReason('slot_closed');
}

/** The 409 of a time outside the doctor's hours on a day they work: `slot_closed`, naming the hours (bug 118). */
function outsideDoctorHoursError(window: { startsAt: number; endsAt: number }): ConflictError {
  return new ConflictError('errors:slotOutsideDoctorHours', {
    starts_at: clockTimeOfMinutes(window.startsAt),
    ends_at: clockTimeOfMinutes(window.endsAt),
  }).withReason('slot_closed');
}

/**
 * The hours a booking on the date must fit, or why the day is closed: the branch inactive, a day it
 * does not work, a holiday, or the doctor off that day (sub-domains 1 and 2).
 */
async function bookingWindow(options: {
  organizationId: number;
  branchId: number;
  date: string;
  doctorMembershipId: number | null;
  /** Holds the branch until the booking commits, so a close waits for it (LS9) — a write only. */
  forShare?: boolean;
}): Promise<BookingWindow> {
  const hours = await findBranchBookingHours({
    organizationId: options.organizationId,
    branchId: options.branchId,
    forShare: options.forShare,
  });
  if (!hours) throw new NotFoundError('Branch');
  const window: BookingWindow = {
    closure: null,
    opensAt: minutesOfClockTime(hours.opens_at),
    closesAt: minutesOfClockTime(hours.closes_at),
    doctorStartsAt: null,
    doctorEndsAt: null,
  };
  const weekday = weekdayOfCalendarDate(options.date);
  if (!hours.is_active) return { ...window, closure: { reason: 'branch_inactive', label: null } };
  if (!hours.working_days.includes(weekday)) {
    return { ...window, closure: { reason: 'closed_day', label: null } };
  }
  const holidays = await branchHolidaysRepository.list(options.organizationId, {
    limit: 1,
    equals: { branch_id: options.branchId, holiday_date: options.date },
    withTotal: false,
  });
  const holiday = holidays.items[0];
  if (holiday) return { ...window, closure: { reason: 'holiday', label: String(holiday.label) } };
  if (options.doctorMembershipId === null) return window;
  const doctor = await findMembershipWorkingHours({
    organizationId: options.organizationId,
    membershipId: options.doctorMembershipId,
  });
  if (!doctor) return window;
  if (!doctor.working_days.includes(weekday)) {
    return { ...window, closure: { reason: 'doctor_off', label: null } };
  }
  return {
    ...window,
    doctorStartsAt: minutesOfClockTime(doctor.work_starts_at),
    doctorEndsAt: minutesOfClockTime(doctor.work_ends_at),
  };
}

/** The people a booking names, with the refusal of one who is not active here. */
const PEOPLE_REFUSALS = {
  doctor_membership_id: 'errors:validation.appointmentDoctorNotActive',
  therapist_membership_id: 'errors:validation.appointmentTherapistNotActive',
} as const;

/** The people a write names. */
function peopleOf(values: Record<string, unknown>) {
  const { doctor_membership_id, therapist_membership_id } = values;
  return { doctor_membership_id, therapist_membership_id };
}

/**
 * Nobody is booked with a member who cannot work: a doctor or therapist who is suspended, has not
 * joined yet or has left is a 400 naming the field, as a task's owner who cannot work is.
 */
async function assertPeopleActive({
  people,
  organizationId,
}: {
  people: Readonly<Partial<Record<keyof typeof PEOPLE_REFUSALS, unknown>>>;
  organizationId: number;
}): Promise<void> {
  const named = Object.entries(people).filter(
    (entry): entry is [keyof typeof PEOPLE_REFUSALS, number] => typeof entry[1] === 'number',
  );
  const active = await findActiveMembershipIds({
    organizationId,
    membershipIds: named.map(([, membershipId]) => membershipId),
  });
  const inactive = named.find(([, membershipId]) => !active.has(membershipId));
  if (!inactive) return;
  throw fieldValidationError({ field: inactive[0], messageKey: PEOPLE_REFUSALS[inactive[0]] });
}

/**
 * Refuses a booking the slot rules forbid (6.9): a past start, a closed day, a time outside the
 * branch's hours or the doctor's (A4). A clash with another booking is the database's — the
 * exclusion constraints (A3), mapped to `slot_taken` by the service.
 */
async function assertBookable({
  booking,
  context,
}: {
  booking: Booking;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const now = await organizationNow(context);
  const startsInPast =
    booking.date < now.today ||
    (booking.date === now.today && booking.startMinutes < now.nowMinutes);
  if (startsInPast) throw new ConflictError('errors:slotInPast').withReason('slot_in_past');
  const window = await bookingWindow({ ...booking, forShare: true });
  if (window.closure) throw slotClosedError(window.closure);
  const end = booking.startMinutes + booking.durationMinutes;
  if (booking.startMinutes < window.opensAt || end > window.closesAt) {
    throw new ConflictError('errors:slotOutsideHours', {
      opens_at: clockTimeOfMinutes(window.opensAt),
      closes_at: clockTimeOfMinutes(window.closesAt),
    }).withReason('slot_outside_hours');
  }
  const { doctorStartsAt, doctorEndsAt } = window;
  if (doctorStartsAt === null || doctorEndsAt === null) return;
  if (booking.startMinutes < doctorStartsAt || end > doctorEndsAt) {
    throw outsideDoctorHoursError({ startsAt: doctorStartsAt, endsAt: doctorEndsAt });
  }
}

/** The refusal of an offering a booking cannot name, by why (O13, O5 — bug 198). */
const OFFERING_REFUSALS: Readonly<Record<OfferingSaleRefusal, string>> = {
  not_active: 'errors:validation.appointmentOfferingNotActive',
  not_at_branch: 'errors:validation.appointmentOfferingNotAtBranch',
};

/** The same refusals for a copy, whose body names no offering (A7). */
const COPY_OFFERING_REFUSALS: Readonly<Record<OfferingSaleRefusal, string>> = {
  not_active: 'errors:validation.appointmentCopyOfferingNotActive',
  not_at_branch: 'errors:validation.appointmentCopyOfferingNotAtBranch',
};

/**
 * O13, O5 (bug 198): a booking names only an offering that is switched on and sold at its branch —
 * 400 on `offering_id`. `checkActive: false` checks the branch alone: a visit moved to another
 * branch keeps an offering switched off since. The offering is held until the booking commits.
 */
async function assertOfferingSold(options: {
  offeringId: number;
  branchId: number;
  checkActive: boolean;
  /** A copy (A7) names its source's offering without sending one — its message says so. */
  isCopy?: boolean;
}): Promise<void> {
  const refusal = await findOfferingSaleRefusal(options);
  if (refusal === null) return;
  const messages = options.isCopy ? COPY_OFFERING_REFUSALS : OFFERING_REFUSALS;
  throw fieldValidationError({ field: 'offering_id', messageKey: messages[refusal] });
}

/**
 * How a refusal of a person who does not work at the branch is worded: a booking picks another
 * person or branch; a move keeps the visit's own person, who left since; a copy books a new visit.
 */
type PeopleWording = 'booking' | 'move' | 'copy';

/** The named refusals of a move and a copy, by field — a booking's are {@link NOT_AT_BRANCH_REFUSALS}. */
const LEFT_BRANCH_REFUSALS: Readonly<
  Record<Exclude<PeopleWording, 'booking'>, Record<keyof typeof NOT_AT_BRANCH_REFUSALS, string>>
> = {
  move: {
    doctor_membership_id: 'errors:validation.appointmentMoveDoctorLeftBranch',
    therapist_membership_id: 'errors:validation.appointmentMoveTherapistLeftBranch',
  },
  copy: {
    doctor_membership_id: 'errors:validation.appointmentCopyDoctorLeftBranch',
    therapist_membership_id: 'errors:validation.appointmentCopyTherapistLeftBranch',
  },
};

/** The refusals of a person who does not work at the visit's branch, by field (bug 202). */
const NOT_AT_BRANCH_REFUSALS = {
  doctor_membership_id: {
    named: 'errors:validation.appointmentDoctorNotAtBranch',
    unnamed: 'errors:validation.appointmentDoctorNotAtThisBranch',
  },
  therapist_membership_id: {
    named: 'errors:validation.appointmentTherapistNotAtBranch',
    unnamed: 'errors:validation.appointmentTherapistNotAtThisBranch',
  },
} as const;

/**
 * Bug 202: the doctor and the therapist a visit names work at its branch — or a role of theirs
 * reads every branch (`branch:read`: owner, admin), as staff see only their branches' visits and
 * would never see this one. Else a 400 on the field naming the person and the branch.
 *
 * @remarks
 * - **Algorithm:** holds the branch row `FOR SHARE` first, then each person's branch row
 *   `FOR SHARE` (`TasksRepository.membershipReadsBranch`) — the order a team save locks them in
 *   (the branch row, then its member rows), so a removal from the team and the booking take turns
 *   and never deadlock, on every path: create, walk-in, move, reinstate, restore.
 */
async function assertPeopleAtBranch(options: {
  organizationId: number;
  branchId: number;
  people: Readonly<Partial<Record<keyof typeof NOT_AT_BRANCH_REFUSALS, unknown>>>;
  /** How a refusal reads (`booking` when absent). */
  wording?: PeopleWording;
}): Promise<void> {
  const named = Object.entries(options.people).filter(
    (entry): entry is [keyof typeof NOT_AT_BRANCH_REFUSALS, number] => typeof entry[1] === 'number',
  );
  if (named.length === 0) return;
  await findBranchBookingHours({
    organizationId: options.organizationId,
    branchId: options.branchId,
    forShare: true,
  });
  for (const [field, membershipId] of named) {
    const works = await tasksRepository.membershipReadsBranch({
      organizationId: options.organizationId,
      branchId: options.branchId,
      membershipId,
      forShare: true,
    });
    if (works) continue;
    const { member_name: person, branch_name: branch } =
      await branchMembersRepository.findMemberAndBranchNames({
        organization_id: options.organizationId,
        branch_id: options.branchId,
        membership_id: membershipId,
      });
    const refusal = NOT_AT_BRANCH_REFUSALS[field];
    const wording = options.wording ?? 'booking';
    const namedKey = wording === 'booking' ? refusal.named : LEFT_BRANCH_REFUSALS[wording][field];
    throw person !== null && branch !== null
      ? fieldValidationError({ field, messageKey: namedKey, messageParams: { person, branch } })
      : fieldValidationError({ field, messageKey: refusal.unnamed });
  }
}

/**
 * A copy (A7) leaves out its source's therapist when they no longer work at the branch — optional,
 * and nobody sent one — as it leaves out one who cannot work (bug 202). The branch row is held first,
 * then the therapist's branch row, the order {@link assertPeopleAtBranch} and a team save lock in.
 */
async function leaveOutTherapistWhoLeft(options: {
  values: Record<string, unknown>;
  organizationId: number;
  branchId: number;
}): Promise<void> {
  const membershipId = idOf(options.values.therapist_membership_id);
  if (membershipId === null) return;
  await findBranchBookingHours({
    organizationId: options.organizationId,
    branchId: options.branchId,
    forShare: true,
  });
  const works = await tasksRepository.membershipReadsBranch({
    organizationId: options.organizationId,
    branchId: options.branchId,
    membershipId,
    forShare: true,
  });
  if (!works) options.values.therapist_membership_id = null;
}

/**
 * LS9: a booking that comes back outside {@link assertBookable} — a restore, an undone check-in — is
 * refused at a closed branch when it is still to come (`slot_closed`), as a close is refused while
 * one is. The branch is held as a booking holds it. Answers whether the visit is still to come.
 */
async function assertComingVisitBranchOpen({
  row,
  context,
}: {
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<boolean> {
  const { today } = await organizationNow(context);
  if (String(row.appointment_date) < today) return false;
  const hours = await findBranchBookingHours({
    organizationId: context.organizationId,
    branchId: Number(row.branch_id),
    forShare: true,
  });
  if (!hours?.is_active) throw slotClosedError({ reason: 'branch_inactive', label: null });
  return true;
}

/** A2: the room and the machine belong to the appointment's branch — 400 naming the field. */
async function assertPlaceInBranch(merged: Record<string, unknown>): Promise<void> {
  const places = [
    { field: 'branch_room_id', repository: branchRoomsRepository },
    { field: 'branch_machine_id', repository: branchMachinesRepository },
  ] as const;
  for (const { field, repository } of places) {
    const id = idOf(merged[field]);
    if (id === null) continue;
    const place = await repository.findById(id);
    if (place?.branch_id !== merged.branch_id) {
      throw fieldValidationError({
        field,
        messageKey: 'errors:validation.appointmentPlaceOtherBranch',
      });
    }
  }
}

/** Whether a write's value differs from the stored one (times compared as `HH:mm`). */
function changed({
  field,
  value,
  existing,
}: {
  field: string;
  value: unknown;
  existing: BaseRecordRow;
}): boolean {
  if (value === undefined) return false;
  if (field === 'start_time') return value !== toHourMinute(String(existing.start_time));
  return value !== existing[field];
}

/**
 * Bug 198 on a change: a new offering must be switched on and sold at the visit's branch; a new
 * branch must sell the offering the visit keeps (switched off since or not — old data still moves).
 * Nothing else re-checks the offering: a note or a new day keeps what was booked.
 */
async function assertOfferingFitsUpdate({
  values,
  existing,
}: {
  values: Record<string, unknown>;
  existing: BaseRecordRow;
}): Promise<void> {
  const offeringChanged = changed({ field: 'offering_id', value: values.offering_id, existing });
  const branchChanged = changed({ field: 'branch_id', value: values.branch_id, existing });
  if (!(offeringChanged || branchChanged)) return;
  const offeringId = idOf(offeringChanged ? values.offering_id : existing.offering_id);
  if (offeringId === null) return;
  await assertOfferingSold({
    offeringId,
    branchId: Number(values.branch_id ?? existing.branch_id),
    checkActive: offeringChanged,
  });
}

/** The 409 of a move the floor or the lifecycle does not allow (A5, A11). */
function notAllowed({ action, status }: { action: string; status: string }): ConflictError {
  return new ConflictError('errors:recordTransitionNotAllowed', { action, status }).withReason(
    'transition_not_allowed',
  );
}

/**
 * A walk-in (A6): today at now (on the 5-minute grid), checked in at once, stage `waiting`. The
 * person came, so the undo of its check-in leaves it confirmed.
 */
async function placeWalkIn({
  values,
  context,
}: {
  values: Record<string, unknown>;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const now = await organizationNow(context);
  const at = serverDate();
  values.appointment_date = now.today;
  values.start_time = clockTimeOfMinutes(
    now.nowMinutes - (now.nowMinutes % APPOINTMENT_DURATION_STEP),
  );
  values.status = APPOINTMENT_STATUS.CHECKED_IN;
  values.status_before_check_in = APPOINTMENT_STATUS.CONFIRMED;
  values.checked_in_at = at;
  values.visit_stage = APPOINTMENT_VISIT_STAGE_VALUES[0];
  values.visit_stage_changed_at = at;
}

/** A13: a booking without a label takes its offering's name — 400 on `service_label` without either. */
async function fillServiceLabel(values: Record<string, unknown>): Promise<void> {
  if (values.service_label !== undefined) return;
  const offering =
    typeof values.offering_id === 'number'
      ? await offeringsRepository.findById(values.offering_id)
      : null;
  if (!offering) {
    throw fieldValidationError({
      field: 'service_label',
      messageKey: 'errors:validation.appointmentServiceLabelRequired',
    });
  }
  values.service_label = String(offering.name).slice(0, 120);
}

/**
 * A check-in converts (A14, L8): the contact's open lead moves to `clinic_visited` — or, with none
 * open, a lead closed Lost / Not interested within 90 days is won back (K-WB, AF2) — with a `system`
 * line in its stream, and a contact without a patient file gets one — home branch and usual doctor
 * from the appointment, `lead_id` the lead (P10), not yet converted (P4) — in the check-in's
 * transaction.
 */
async function convertAtCheckIn({
  row,
  context,
}: {
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const contactId = row.contact_id as number;
  const userId = context.userId;
  const visitedLeadId = await leadsRepository.markVisited({ contactId, userId });
  // K-WB (AF2, D2): with no open lead, a lead closed Lost / Not interested lately is won back
  const leadId = visitedLeadId ?? (await leadsRepository.winBack({ contactId, userId }));
  if (leadId !== null) {
    await contactActivitiesRepository.insert({
      organization_id: context.organizationId,
      contact_id: contactId,
      type: CONTACT_ACTIVITY_TYPE.SYSTEM,
      body: visitedLeadId === null ? WIN_BACK_ACTIVITY_BODY : CHECK_IN_ACTIVITY_BODY,
      appointment_id: row.id,
      created_by_user_id: userId,
      updated_by_user_id: userId,
    });
  }
  if ((await contactsRepository.findPatientFile(contactId)) !== null) return;
  // P4: opening the file does not convert it — the first treatment does (7.H)
  const file = await patientsRepository.insert({
    organization_id: context.organizationId,
    contact_id: contactId,
    home_branch_id: row.branch_id,
    doctor_membership_id: row.doctor_membership_id,
    lead_id: leadId,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  // What the person bought before their earlier file was deleted comes along
  await patientOfferingsRepository.followPerson({
    organizationId: context.organizationId,
    contactId,
    patientId: file.id,
    userId: context.userId,
  });
}

/** What ended the person's last booking — the key of {@link LEAD_BOOKING_ENDED_ACTIVITY_BODIES}. */
function bookingEndCause(change: BaseRecordChange): string {
  return change.kind === 'transition' ? String(change.action) : change.kind;
}

/**
 * L11: the person's open lead follows their bookings ({@link LeadsRepository.followBookings}) — a
 * booking still to happen puts it in `appointment_scheduled`; the end of the last one (a cancel, a
 * no-show, a removal) puts it back in `follow_up`, its follow-up date now — with a `system` line in
 * the person's stream when it moves. A move (a reschedule) keeps the booking, so the lead stays.
 * Runs after the check-in conversion, so a checked-in person's lead is already `clinic_visited`
 * and stays.
 */
async function followLeadBookings({
  row,
  change,
  context,
}: {
  row: BaseRecordRow;
  change: BaseRecordChange;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const contactId = Number(row.contact_id);
  const moved = await leadsRepository.followBookings({ contactId, userId: context.userId });
  if (!moved) return;
  const body =
    moved.status === LEAD_STATUS.APPOINTMENT_SCHEDULED
      ? LEAD_BOOKED_ACTIVITY_BODY
      : (LEAD_BOOKING_ENDED_ACTIVITY_BODIES[bookingEndCause(change)] ??
        LEAD_BOOKING_ENDED_ACTIVITY_BODY);
  await contactActivitiesRepository.insert({
    organization_id: context.organizationId,
    contact_id: contactId,
    type: CONTACT_ACTIVITY_TYPE.SYSTEM,
    body,
    appointment_id: row.id,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
}

/** CT11: the appointment's doctor and therapist handle its contact. */
async function addTeamToContact({
  row,
  context,
}: {
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const membershipIds = [row.doctor_membership_id, row.therapist_membership_id].filter(
    (id): id is number => typeof id === 'number',
  );
  await contactMembersRepository.addForContact({
    organizationId: context.organizationId,
    contactId: row.contact_id as number,
    membershipIds,
    userId: context.userId,
  });
}

/** Adds what an appointment reads of others to a page (A1): the contact summary, its patient file and open lead. */
async function decorateAppointments({
  outputs,
  context,
}: {
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { organizationId } = context;
  const contactIds = [...new Set(outputs.map((output) => String(output.contact_id)))];
  const contacts = new Map(
    (await contactsRepository.findSummaries(contactIds, organizationId)).map((contact) => [
      contact.id,
      contact,
    ]),
  );
  const patientFiles = await contactsRepository.findPatientFiles(contactIds, organizationId);
  const openLeads = await leadsRepository.findOpenLeadsOfContacts(contactIds, organizationId);
  for (const output of outputs) {
    const contactId = String(output.contact_id);
    const contact = contacts.get(contactId);
    output.contact = contact
      ? {
          id: contact.id,
          contact_number: contact.contact_number,
          first_name: contact.first_name,
          last_name: contact.last_name,
          primary_phone: contact.primary_phone,
        }
      : null;
    output.patient_id = patientFiles.get(contactId)?.id ?? null;
    output.lead_id = openLeads.get(contactId)?.id ?? null;
  }
}

/** The days of a `daily-counts` window, after checking it is 1 to 62 days (400 on `date_to`). */
function countsWindow(input: Record<string, unknown>): { from: string; days: number } {
  const from = String(input.date_from);
  const days = daysBetweenCalendarDates({ from, to: String(input.date_to) }) + 1;
  if (days < 1 || days > APPOINTMENT_DAILY_COUNTS_MAX_DAYS) {
    throw fieldValidationError({
      field: 'date_to',
      messageKey: 'errors:validation.appointmentCountsRange',
      messageParams: { days: APPOINTMENT_DAILY_COUNTS_MAX_DAYS },
    });
  }
  return { from, days };
}

/**
 * The booking a `slots` read moves (`exclude_appointment_id`), as its internal id — a live booking
 * of this organization (RLS and the organization filter: another clinic's id is unknown here, a
 * 400 naming the field) in a branch the caller can see (a 404 otherwise, as its own read is).
 */
async function excludedAppointmentId({
  publicId,
  organizationId,
  branchScope,
  repository,
}: {
  publicId: unknown;
  organizationId: number;
  branchScope: BaseRecordCollectionInput['branchScope'];
  repository: AppointmentsRepository;
}): Promise<number | null> {
  if (typeof publicId !== 'string') return null;
  const row = await repository.findByPublicId(publicId, organizationId);
  if (!row) {
    throw fieldValidationError({
      field: 'exclude_appointment_id',
      messageKey: 'errors:validation.recordReferenceNotFound',
      messageParams: { id: publicId, label: 'appointment' },
    });
  }
  // Every branch the caller sees (none requested) — the slots' own scope is the one branch asked.
  const visible = await branchScope();
  if (visible && !visible.ids.includes(Number(row.branch_id))) {
    throw new NotFoundError('Appointment');
  }
  return Number(row.id);
}

/**
 * The free slots of a day (6.8 #3): the branch's hours, working days and holidays, the doctor's
 * days and hours, and the doctor's, room's and machine's bookings — the exclusion rules' read. The
 * booking being moved (`exclude_appointment_id`) does not block itself; every other one does.
 */
async function slotsOfDay({
  collection: { input, context, branchScope, resolveReferences },
  repository,
}: {
  collection: BaseRecordCollectionInput;
  repository: AppointmentsRepository;
}): Promise<unknown> {
  const scope = await branchScope([String(input.branch_id)]);
  // One who has left is no reference any more, but the booking being moved still names them
  const isDoctorInactive = await isInactiveMember({
    organizationId: context.organizationId,
    publicId: input.doctor_membership_id,
  });
  const references: Record<string, unknown> = {
    branch_id: input.branch_id,
    doctor_membership_id: isDoctorInactive ? undefined : input.doctor_membership_id,
    branch_room_id: input.branch_room_id,
    branch_machine_id: input.branch_machine_id,
  };
  await resolveReferences(references);
  const branchId = Number(references.branch_id);
  if (scope && !scope.ids.includes(branchId)) throw new NotFoundError('Branch');
  const excludeAppointmentId = await excludedAppointmentId({
    publicId: input.exclude_appointment_id,
    organizationId: context.organizationId,
    branchScope,
    repository,
  });
  const date = String(input.appointment_date);
  const duration = Number(input.duration_minutes);
  const step = Number(input.step_minutes ?? DEFAULT_SLOT_STEP_MINUTES);
  const now = await organizationNow(context);
  const closed = ({
    reason,
    label = null,
  }: {
    reason: string;
    label?: string | null | undefined;
  }) => ({
    appointment_date: date,
    is_open: false,
    closed_reason: reason,
    closed_label: label,
    slots: [],
  });
  if (date < now.today) return closed({ reason: 'past' });
  if (isDoctorInactive) return closed({ reason: 'doctor_inactive' });
  const doctorId = idOf(references.doctor_membership_id);
  const doctorElsewhere =
    doctorId !== null &&
    !(await tasksRepository.membershipReadsBranch({
      organizationId: context.organizationId,
      branchId,
      membershipId: doctorId,
    }));
  if (doctorElsewhere) return closed({ reason: 'doctor_not_at_branch' });
  const window = await bookingWindow({
    organizationId: context.organizationId,
    branchId,
    date,
    doctorMembershipId: doctorId,
  });
  if (window.closure) return closed({ reason: window.closure.reason, label: window.closure.label });
  const busy = (
    await repository.findBusySpans({
      organizationId: context.organizationId,
      date,
      resources: {
        doctor_membership_id: doctorId,
        branch_room_id: idOf(references.branch_room_id),
        branch_machine_id: idOf(references.branch_machine_id),
      },
      excludeAppointmentId,
    })
  ).map((span) => {
    const start = minutesOfClockTime(span.start);
    return { start, end: start + span.durationMinutes };
  });
  const opensAt = Math.max(window.opensAt, window.doctorStartsAt ?? window.opensAt);
  const closesAt = Math.min(window.closesAt, window.doctorEndsAt ?? window.closesAt);
  const slots: { start_time: string; end_time: string }[] = [];
  for (let start = opensAt; start + duration <= closesAt; start += step) {
    if (date === now.today && start < now.nowMinutes) continue;
    const end = start + duration;
    if (busy.some((interval) => interval.start < end && start < interval.end)) continue;
    slots.push({ start_time: clockTimeOfMinutes(start), end_time: clockTimeOfMinutes(end) });
  }
  return { appointment_date: date, is_open: true, closed_reason: null, closed_label: null, slots };
}

/** The counts per day and status of a window (6.8 #4) — every day and every status, zeros included. */
async function dailyCounts({
  input,
  context,
  repository,
  branchScope,
  resolveReferences,
}: BaseRecordCollectionInput): Promise<unknown> {
  const window = countsWindow(input);
  const references: Record<string, unknown> = { doctor_membership_id: input.doctor_membership_id };
  await resolveReferences(references);
  const rows = await repository.groupCounts({
    organizationId: context.organizationId,
    columns: ['appointment_date', 'status'],
    equals: { doctor_membership_id: references.doctor_membership_id },
    ranges: {
      appointment_date: {
        from: window.from,
        to: addDaysToCalendarDate({ date: window.from, days: window.days }),
      },
    },
    branchScope: await branchScope(splitRecordIds(input.branch_ids as string | undefined)),
  });
  const days = new Map<string, { total: number; by_status: Record<string, number> }>();
  for (let offset = 0; offset < window.days; offset += 1) {
    const byStatus = Object.fromEntries(APPOINTMENT_STATUS_VALUES.map((status) => [status, 0]));
    days.set(addDaysToCalendarDate({ date: window.from, days: offset }), {
      total: 0,
      by_status: byStatus,
    });
  }
  for (const row of rows) {
    const day = days.get(String(row.appointment_date));
    if (!day) continue;
    const count = Number(row.count);
    day.total += count;
    day.by_status[String(row.status)] = (day.by_status[String(row.status)] ?? 0) + count;
  }
  return [...days].map(([appointmentDate, day]) => ({ appointment_date: appointmentDate, ...day }));
}

/** Why a visit of each status keeps its slot, in plain words (routes-final 6.9, bug 156). */
const NOT_MOVABLE_MESSAGES: Readonly<Record<string, string>> = {
  [APPOINTMENT_STATUS.CHECKED_IN]: 'errors:appointmentNotMovableCheckedIn',
  [APPOINTMENT_STATUS.COMPLETED]: 'errors:appointmentNotMovableCompleted',
  [APPOINTMENT_STATUS.CANCELLED]: 'errors:appointmentNotMovableCancelled',
  [APPOINTMENT_STATUS.NO_SHOW]: 'errors:appointmentNotMovableNoShow',
};

/**
 * WC-7: the visit's booking messages start over — no confirm asked, no "Yes" kept, the slot set
 * now — so the rules run writes a new confirm request. A move, a reinstate and a restore of a
 * scheduled visit (bug 104) each fill these into their write.
 */
function startBookingMessagesOver(values: Record<string, unknown>): void {
  Object.assign(values, APPOINTMENT_BOOKING_MESSAGES_RESET);
  values.slot_set_at = serverDate();
}

/**
 * Bug 104: whether a confirmed visit's day-before reminder was taken by its delete — the visit
 * stands at `reminder_queued` (the rules run queued it; only `not_sent` and `confirm_requested` are
 * picked for a reminder) and no reminder of its current slot (since `slot_set_at`) is left but the
 * one the delete stopped. A reminder already sent, or failed on its own, is not sent again; one
 * sent for a slot the visit had before a move or a reinstate does not count. `not_sent` and `confirm_requested` are
 * still picked, and nothing else stands between them and a reminder.
 */
async function reminderStoppedByDelete({
  repository,
  deleted,
}: {
  repository: AppointmentsRepository;
  deleted: BaseRecordRow;
}): Promise<boolean> {
  if (deleted.reminder_status !== APPOINTMENT_REMINDER_STATUS.REMINDER_QUEUED) return false;
  return !(await repository.hasUnstoppedBookingReminder(Number(deleted.id)));
}

/**
 * Checks a move of a booking (6.9): still movable, its doctor active, bookable, and stamped as
 * rescheduled (A5). A walk-in moved to another day or start is a planned booking from then on — it
 * holds its time like any other (A3).
 */
async function prepareMove({
  values,
  existing,
  context,
}: {
  values: Record<string, unknown>;
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (!(APPOINTMENT_MOVABLE_STATUS_VALUES as readonly unknown[]).includes(existing.status)) {
    const messageKey =
      NOT_MOVABLE_MESSAGES[String(existing.status)] ?? 'errors:appointmentNotMovable';
    throw new ConflictError(messageKey).withReason('appointment_not_movable');
  }
  await assertPeopleActive({
    people: {
      doctor_membership_id: values.doctor_membership_id ?? existing.doctor_membership_id,
    },
    organizationId: context.organizationId,
  });
  await assertBookable({
    booking: bookingOf({ organizationId: context.organizationId, values, existing }),
    context,
  });
  const moved = MOVE_FIELDS.some((field) => changed({ field, value: values[field], existing }));
  if (!moved) return;
  // The slot it left; a branch alone keeps its slot.
  const slotMoved = (['appointment_date', 'start_time'] as const).some((field) =>
    changed({ field, value: values[field], existing }),
  );
  if (slotMoved) {
    const { timeZone } = await organizationNow(context);
    values.rescheduled_from = instantInTimeZone({
      date: String(existing.appointment_date),
      time: String(existing.start_time),
      timeZone,
    });
  }
  values.move_count = Number(existing.move_count) + 1;
  values.is_walk_in = false;
  // A confirmed booking moved returns to scheduled (A5), and its messages start over (WC-7)
  values.status = APPOINTMENT_STATUS.SCHEDULED;
  startBookingMessagesOver(values);
}

/** WC-16 (D79): the member who booked the visit joins the involved members of the person's open lead. */
async function involveBooker({
  row,
  context,
}: {
  row: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const membershipId = await findMembershipIdOfUser({
    organizationId: context.organizationId,
    userId: context.userId,
  });
  if (membershipId === null) return;
  await leadsRepository.involveInOpenLead({
    organizationId: context.organizationId,
    contactId: Number(row.contact_id),
    membershipId,
    userId: context.userId,
  });
}

/** Whether a write moved the booking to another day, time or branch — {@link prepareMove} counted it. */
function wasMoved({ row, change }: { row: BaseRecordRow; change: BaseRecordChange }): boolean {
  return (
    change.kind === 'update' &&
    change.before !== undefined &&
    Number(row.move_count) > Number(change.before.move_count)
  );
}

/** The lifecycle actions that end what the booking's messages were about (WC-7). */
const BOOKING_MESSAGE_STOPPING_ACTIONS: ReadonlySet<string> = new Set([
  'cancel',
  'no-show',
  'reinstate',
]);

/** Whether a write changed the booking's status — a lifecycle action, or a move back to scheduled. */
function changedStatus({ row, change }: { row: BaseRecordRow; change: BaseRecordChange }): boolean {
  return change.before !== undefined && row.status !== change.before.status;
}

/**
 * WC-5, WC-7 (launch D78): a move, a cancel, a no-show, a reinstate or a delete stops the booking
 * message still waiting in the queue; a booking, a move, a status change (a reinstate among them —
 * D81 T7, WC-48), a delete and a restore (bug 104 — a scheduled visit restored asks for its
 * confirm again, a confirmed one gets the reminder its delete stopped) ask for the rules run right after the commit — it sends the confirm
 * request, and a confirm, a check-in or a cancel closes its task at once.
 */
async function followBookingMessages({
  repository,
  row,
  change,
  context,
}: {
  repository: AppointmentsRepository;
  row: BaseRecordRow;
  change: BaseRecordChange;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const moved = wasMoved({ row, change });
  const action = change.kind === 'transition' ? change.action : undefined;
  const stops =
    moved ||
    change.kind === 'delete' ||
    (action !== undefined && BOOKING_MESSAGE_STOPPING_ACTIONS.has(action));
  if (stops) await repository.stopQueuedBookingMessages(Number(row.id));
  const asksForRun =
    change.kind === 'create' ||
    change.kind === 'delete' ||
    change.kind === 'restore' ||
    moved ||
    changedStatus({ row, change });
  if (asksForRun) {
    const { organizationPublicId } = context.scope;
    await runEnqueueAfterCommit(() => requestTaskRulesRun(organizationPublicId));
  }
}

/** A check-in waits for the booking's day, a no-show for its start (6.9) — 409 `appointment_not_due` before. */
async function assertDue({
  action,
  existing,
  context,
}: {
  action: 'check-in' | 'no-show';
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const now = await organizationNow(context);
  const date = String(existing.appointment_date);
  const started =
    date < now.today ||
    (date === now.today && minutesOfClockTime(String(existing.start_time)) <= now.nowMinutes);
  if ((action === 'no-show' && !started) || (action === 'check-in' && date > now.today)) {
    throw new ConflictError('errors:appointmentNotDue', { action }).withReason(
      'appointment_not_due',
    );
  }
}

/**
 * The status a visit had when it was checked in. Checked in before that was kept, nothing says it was
 * confirmed — but a walk-in came in person.
 */
function statusBeforeCheckIn(visit: BaseRecordRow): unknown {
  const unknown =
    visit.is_walk_in === true ? APPOINTMENT_STATUS.CONFIRMED : APPOINTMENT_STATUS.SCHEDULED;
  return visit.status_before_check_in ?? unknown;
}

/**
 * The lifecycle's own checks (6.9): due dates, an active doctor for a booking brought back, the
 * floor's forward-only stage, pause and resume (A5, A11) — and the status a check-in's undo puts back.
 */
async function prepareLifecycle({
  action,
  values,
  existing,
  context,
}: {
  action: string;
  values: Record<string, unknown>;
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const status = String(existing.status);
  if (action === 'reinstate') {
    startBookingMessagesOver(values);
    await assertPeopleActive({
      people: { doctor_membership_id: existing.doctor_membership_id },
      organizationId: context.organizationId,
    });
    await assertBookable({
      booking: bookingOf({ organizationId: context.organizationId, values: {}, existing }),
      context,
    });
    await assertPeopleAtBranch({
      organizationId: context.organizationId,
      branchId: Number(existing.branch_id),
      people: peopleOf(existing),
    });
  } else if (action === 'check-in' || action === 'no-show') {
    await assertDue({ action, existing, context });
    if (action === 'check-in') values.status_before_check_in = status;
  } else if (action === 'undo-check-in') {
    if (existing.visit_stage !== APPOINTMENT_VISIT_STAGE_VALUES[0]) {
      throw new ConflictError('errors:visitStarted').withReason('visit_started');
    }
    values.status = statusBeforeCheckIn(existing);
    await assertComingVisitBranchOpen({ row: existing, context });
  } else if (action === 'stage') {
    const order = APPOINTMENT_VISIT_STAGE_VALUES as readonly unknown[];
    if (order.indexOf(values.visit_stage) <= order.indexOf(existing.visit_stage)) {
      throw notAllowed({
        action: `stage:${String(values.visit_stage)}`,
        status: String(existing.visit_stage),
      });
    }
  } else if (action === 'pause' && existing.visit_paused_at !== null) {
    throw notAllowed({ action, status: 'paused' });
  } else if (action === 'resume' && existing.visit_paused_at === null) {
    throw notAllowed({ action, status });
  }
}

/**
 * The appointments rules (launch ROUTE #132, routes-final 6): the slot rules on every booking
 * (A3, A4), walk-ins (A6), moves (A5), the lifecycle and the floor (A5, A10, A11), the check-in
 * conversion (A14), the lead that follows the bookings (L11), the team on the contact (CT11), the contact summary, and the calendar's
 * `slots` and `daily-counts` reads.
 *
 * @remarks
 * - **Algorithm:** a create, a move (`PATCH` of a placing field) and a reinstate need an active
 *   doctor ({@link assertPeopleActive} — a therapist too when the write names one) and pass
 *   {@link assertBookable} — past, closed day, branch hours, doctor's days and hours; the database's
 *   exclusion constraints refuse a clash (`slot_taken`). A restore or an undone check-in of a visit
 *   still to come is refused at a closed branch only ({@link assertComingVisitBranchOpen}). A room
 *   or machine of another branch is a 400 (A2); a booking without a label takes its offering's name
 *   (A13). An offering is booked only while switched on and offered at the visit's branch (a copy
 *   says so in its own words), and a doctor or therapist only at a branch they work at or with
 *   branch:read — on a create (walk-in and copy too), a new offering, branch, doctor or therapist, a
 *   reinstate and the restore of a visit still to come. The offering row and the people's branch
 *   rows are held `FOR SHARE` — the branch row always before the member rows, as a team save locks
 *   them — so a switch-off or a removal from the team and the booking take turns (bugs 198, 202). A walk-in is placed at
 *   now and checked in at once, outside the slot rules. A move —
 *   another day, start or branch ({@link MOVE_FIELDS}) — counts `move_count`, stamps `slot_set_at` and
 *   `rescheduled_from` when the slot changed, and returns a confirmed booking to `scheduled` and
 *   makes a walk-in a planned booking; its open tasks go with it to another branch. A check-in keeps the
 *   status its undo puts back. Check-in (or a walk-in) converts
 *   (A14) — the open lead, else a lead won back (K-WB). After every write the person's open lead follows their bookings (L11):
 *   `appointment_scheduled` while one is still to happen, back to `follow_up` when the last one is
 *   cancelled, missed or removed — a `system` line in their stream when it moves. The stage moves forward only; pause and resume toggle `visit_paused_at`.
 * - **Failure modes:** `ConflictError` `slot_in_past`, `slot_closed`, `slot_outside_hours`,
 *   `appointment_not_movable`, `appointment_not_due`, `visit_started`, `transition_not_allowed`;
 *   `ValidationError` on `branch_room_id`, `branch_machine_id`, `service_label`, `date_to`,
 *   `offering_id` (not sold here), and on `doctor_membership_id` or `therapist_membership_id` of a
 *   member who is not active or does not work at the branch. Every message is in plain words,
 *   never a reason's code word (bugs 118, 156).
 */
export function createAppointmentsRules(repository: AppointmentsRepository): BaseRecordRules {
  return {
    prepareCreate: async (values, context) => {
      await fillServiceLabel(values);
      await assertPlaceInBranch(values);
      await assertPeopleActive({
        people: peopleOf(values),
        organizationId: context.organizationId,
      });
      const branchId = Number(values.branch_id);
      const offeringId = idOf(values.offering_id);
      const isCopy = values.copied_from_appointment_id != null;
      if (offeringId !== null) {
        await assertOfferingSold({
          offeringId,
          branchId,
          checkActive: true,
          isCopy,
        });
      }
      if (isCopy) {
        await leaveOutTherapistWhoLeft({
          values,
          organizationId: context.organizationId,
          branchId,
        });
      }
      // The branch row, then the people's branch rows — a walk-in too (bug 202)
      await assertPeopleAtBranch({
        organizationId: context.organizationId,
        branchId,
        people: peopleOf(values),
        wording: isCopy ? 'copy' : 'booking',
      });
      if (values.is_walk_in === true) {
        await placeWalkIn({ values, context });
        return;
      }
      await assertBookable({
        booking: bookingOf({ organizationId: context.organizationId, values }),
        context,
      });
    },
    prepareUpdate: async (values, existing, context) => {
      if (values.therapist_membership_id !== existing.therapist_membership_id) {
        await assertPeopleActive({
          people: { therapist_membership_id: values.therapist_membership_id },
          organizationId: context.organizationId,
        });
      }
      // Before the early return: an offering and a therapist are not placing fields (198, 202)
      await assertOfferingFitsUpdate({ values, existing });
      const isNew = (field: string) => changed({ field, value: values[field], existing });
      const merged = { ...existing, ...values };
      const atBranch = {
        organizationId: context.organizationId,
        branchId: Number(merged.branch_id),
      };
      if (isNew('therapist_membership_id') && !isNew('branch_id')) {
        await assertPeopleAtBranch({
          ...atBranch,
          people: { therapist_membership_id: merged.therapist_membership_id },
        });
      }
      if (!SLOT_FIELDS.some(isNew)) return;
      await assertPlaceInBranch(merged);
      await prepareMove({ values, existing, context });
      // Any placing change re-checks both people, as a reinstate does: a new one (or anyone at a new
      // branch) in a booking's words, the visit's own one who left since in a move's (bug 202)
      const people = ['doctor_membership_id', 'therapist_membership_id'] as const;
      const picked = (field: (typeof people)[number]) => isNew('branch_id') || isNew(field);
      const only = (keep: boolean) =>
        Object.fromEntries(
          people.filter((field) => picked(field) === keep).map((field) => [field, merged[field]]),
        );
      await assertPeopleAtBranch({ ...atBranch, people: only(true) });
      await assertPeopleAtBranch({ ...atBranch, people: only(false), wording: 'move' });
    },
    prepareTransition: (action, values, existing, context) =>
      prepareLifecycle({ action, values, existing, context }),
    prepareRestore: async (deleted, context) => {
      if (!(APPOINTMENT_MOVABLE_STATUS_VALUES as readonly unknown[]).includes(deleted.status))
        return;
      if (await assertComingVisitBranchOpen({ row: deleted, context })) {
        // A visit still to come comes back only with people who work at its branch (bug 202)
        await assertPeopleAtBranch({
          organizationId: context.organizationId,
          branchId: Number(deleted.branch_id),
          people: peopleOf(deleted),
        });
      }
      // Bug 104: the delete stopped its messages — a scheduled visit asks again; a confirmed one
      // keeps its confirmation (the person already said yes), and a day-before reminder the delete
      // stopped is owed again.
      const values: Record<string, unknown> = {};
      if (deleted.status === APPOINTMENT_STATUS.SCHEDULED) startBookingMessagesOver(values);
      else if (await reminderStoppedByDelete({ repository, deleted })) {
        values.reminder_status = APPOINTMENT_REMINDER_STATUS.NOT_SENT;
      } else return;
      await repository.writeRemovedBookingMessagesState({
        appointmentId: Number(deleted.id),
        values,
        userId: context.userId,
      });
    },
    afterWrite: async (row, change, context) => {
      const checkedIn =
        (change.kind === 'create' && row.is_walk_in === true) ||
        (change.kind === 'transition' && change.action === 'check-in');
      if (checkedIn) await convertAtCheckIn({ row, context });
      if (checkedIn || change.kind === 'create' || change.kind === 'update') {
        await addTeamToContact({ row, context });
      }
      if (change.kind === 'create') await involveBooker({ row, context });
      if (change.kind === 'update' && change.before?.branch_id !== row.branch_id) {
        await tasksRepository.moveOpenTasksOfAppointment({
          organizationId: context.organizationId,
          appointmentId: Number(row.id),
          branchId: Number(row.branch_id),
        });
      }
      await followLeadBookings({ row, change, context });
      await followBookingMessages({ repository, row, change, context });
    },
    decorate: (outputs, context) => decorateAppointments({ outputs, context }),
    collectionViews: {
      slots: (input) => slotsOfDay({ collection: input, repository }),
      'daily-counts': dailyCounts,
    },
  };
}
