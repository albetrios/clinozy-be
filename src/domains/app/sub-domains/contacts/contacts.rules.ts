import type {
  BaseRecordActionInput,
  BaseRecordRules,
  BaseRecordWriteContext,
} from '@/domains/app/base-record.types.js';
import {
  type BaseRecordRow,
  listChildRows,
  listVisibleBranchIds,
  replaceChildRows,
} from '@/domains/app/base-record.repository.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import {
  calendarDateInTimeZone,
  subtractYearsFromCalendarDate,
  wholeYearsBetweenCalendarDates,
} from '@/shared/utils/validation/record-fields.util.js';
import { CONTACT_REFERRAL_SOURCE } from './contacts.constants.js';
import {
  CONTACT_PHONES_CHILD,
  type ContactPhoneClash,
  type ContactsRepository,
} from './contacts.repository.js';
import type { ContactPreviewOutput } from './contacts.types.js';
import { LeadsRepository } from '@/domains/app/sub-domains/leads/leads.repository.js';
import { AppointmentsRepository } from '@/domains/app/sub-domains/appointments/appointments.repository.js';
import { PatientOfferingsRepository } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.repository.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { PaymentsRepository } from '@/domains/app/sub-domains/billing/payments/payments.repository.js';

/** One number of a write's `phones` (the DTO's defaults applied). */
interface ContactPhoneInput {
  phone: string;
  is_primary: boolean;
  is_on_whatsapp: boolean;
}

/**
 * The time zone of the database's `CURRENT_DATE` — the `chk_contacts_date_of_birth_past` CHECK the
 * app check mirrors, so a date the database would refuse is a 400, never a 500 (CT13).
 */
const DATABASE_TIME_ZONE = 'UTC';

/**
 * CT13: `date_of_birth` is not in the future, and `referred_by_contact_id` is set only while
 * `referral_source` is `patient` — checked on a create's values and on the row a `PATCH` would
 * leave.
 *
 * @remarks
 * - **Failure modes:** `ValidationError` (400) on `date_of_birth` or `referred_by_contact_id`.
 * - **Notes:** the database CHECKs `chk_contacts_date_of_birth_past` and
 *   `chk_contacts_referred_by_patient` hold the same rules.
 */
export function assertContactValues(values: Record<string, unknown>): void {
  if (
    typeof values.date_of_birth === 'string' &&
    values.date_of_birth > calendarDateInTimeZone({ timeZone: DATABASE_TIME_ZONE })
  ) {
    throw fieldValidationError({
      field: 'date_of_birth',
      messageKey: 'errors:validation.contactDateOfBirthFuture',
    });
  }
  if (
    values.referred_by_contact_id != null &&
    values.referral_source !== CONTACT_REFERRAL_SOURCE.PATIENT
  ) {
    throw fieldValidationError({
      field: 'referred_by_contact_id',
      messageKey: 'errors:validation.contactReferredByNotPatient',
    });
  }
}

/** The 409 naming the contact a number already belongs to (CT3 — "Using existing contact <name>"). */
function contactPhoneExistsError(clash: ContactPhoneClash): ConflictError {
  return new ConflictError('errors:contactPhoneExists', {
    phone: clash.phone,
    name: [clash.first_name, clash.last_name].filter(Boolean).join(' '),
    contact_number: clash.contact_number,
  }).withReason('contact_phone_exists');
}

/** The primary number of a valid `phones` set (the DTO holds exactly one). */
function primaryPhoneOf(phones: readonly ContactPhoneInput[]): string {
  return phones.find((entry) => entry.is_primary)!.phone;
}

const leadsRepository = new LeadsRepository();
const appointmentsRepository = new AppointmentsRepository();
const patientOfferingsRepository = new PatientOfferingsRepository();
const paymentsRepository = new PaymentsRepository();

/** One appointment of a contact as its last or next visit. */
type ContactVisit = {
  id: string;
  appointment_date: string;
  start_time: string;
  service_label: string;
  status: string;
};

/** The organization's today (its time zone) — a contact's last and next visit split on it. */
async function organizationToday(context: BaseRecordWriteContext): Promise<string> {
  const { timezone } = await context.ports.organizationSettings(context.scope);
  return calendarDateInTimeZone({ timeZone: timezone });
}

/**
 * AG2: a typed `age` becomes an approximate `date_of_birth` — the organization's today minus that
 * many years — flagged `date_of_birth_is_approximate`; a sent `date_of_birth` (or `null`) is a real
 * one, so the flag turns off. `age` itself is never stored.
 *
 * @remarks
 * - **Notes:** the approximate date is never after the database's today (AA8) — just after midnight
 *   in India the organization's today is ahead of UTC's, and age 0 would otherwise break
 *   `chk_contacts_date_of_birth_past`.
 */
async function applyTypedAge({
  values,
  context,
}: {
  values: Record<string, unknown>;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (typeof values.age === 'number') {
    const approximate = subtractYearsFromCalendarDate({
      date: await organizationToday(context),
      years: values.age,
    });
    const databaseToday = calendarDateInTimeZone({ timeZone: DATABASE_TIME_ZONE });
    // biome-ignore lint/complexity/useMathMinMax: compares YYYY-MM-DD strings; Math.min would return NaN
    values.date_of_birth = approximate > databaseToday ? databaseToday : approximate;
    values.date_of_birth_is_approximate = true;
  } else if ('date_of_birth' in values) {
    values.date_of_birth_is_approximate = false;
  }
  delete values.age;
}

/**
 * CT7: a live lead, patient file or appointment points at the contact, or sessions they bought are
 * still to use (their file was deleted — a new contact would be another person, without them).
 */
async function isInUse({
  repository,
  organizationId,
  contactId,
}: {
  repository: ContactsRepository;
  organizationId: number;
  contactId: number;
}): Promise<boolean> {
  return (
    (await leadsRepository.hasLiveLeadForContact(contactId)) ||
    (await repository.findPatientFile(contactId)) !== null ||
    (await appointmentsRepository.hasLiveAppointmentForContact(contactId)) ||
    (await patientOfferingsRepository.hasActiveOf({ organizationId, contactId }))
  );
}

/** What a contact-access read needs from the caller's write context. */
type ContactAccessContext = Pick<BaseRecordWriteContext, 'can' | 'organizationId' | 'userId'>;

/** What a caller may read of the records about a contact (B1-5) — also what they can open (#170). */
export interface ContactRecordAccess {
  /** `lead:read` — the open lead. */
  leads: boolean;
  /** `patient:read` — the patient file. */
  patients: boolean;
  /** `appointment:read` — the last and next visit. */
  visits: boolean;
  /** `payment:read` — the advances left (bug 151). */
  payments: boolean;
  /** The caller's branches (D9), `null` for every branch — the lead and the visits are a branch's. */
  branchIds: readonly number[] | null;
}

/**
 * The access a list already read for its filters (#170), by the `can` of the one request it was
 * read for — so the page's decoration reuses it instead of asking the rights again.
 */
const accessReadForRequest = new WeakMap<
  BaseRecordWriteContext['can'],
  Promise<ContactRecordAccess>
>();

/**
 * Reads the caller's {@link contactRecordAccess} once for a request and keeps it under `context.can`,
 * so every later {@link contactRecordAccess} with that same `can` — the page's decoration — answers
 * with it (#170).
 *
 * @remarks
 * - **Algorithm:** the caller passes a `can` made for this one request (`ContactsService.list`
 *   wraps the visibility's), so the kept access never outlives the request it was read for.
 * - **Notes:** only a `can` kept here is answered from memory; any other context reads afresh.
 */
export function readContactRecordAccessOnce(
  context: ContactAccessContext,
): Promise<ContactRecordAccess> {
  const access = readContactRecordAccess(context);
  accessReadForRequest.set(context.can, access);
  return access;
}

/**
 * B1-5: a contact is every member's (CT5), the records about it are not — its open lead needs
 * `lead:read`, its patient file `patient:read`, its visits `appointment:read`, its advances
 * `payment:read` (bug 151), and the lead, the visits and the advances must be in one of the caller's
 * branches unless they hold `branch:read` (D9).
 *
 * @remarks
 * - **Algorithm:** asks the caller's five permissions at once; without `branch:read` reads the
 *   branches the caller's membership holds (none for an API key).
 *   The access {@link readContactRecordAccessOnce} kept for this `can` answers without a read.
 * - **Notes:** the decoration of a page and the `is_openable` / `has_open_lead` list filters (#170)
 *   all read it — once per request — so what a row shows and what the search lists follow one rule.
 */
export function contactRecordAccess(context: ContactAccessContext): Promise<ContactRecordAccess> {
  return accessReadForRequest.get(context.can) ?? readContactRecordAccess(context);
}

/** Asks the caller's rights and branches ({@link contactRecordAccess}) — no memory. */
async function readContactRecordAccess(
  context: ContactAccessContext,
): Promise<ContactRecordAccess> {
  const [leads, patients, visits, payments, everyBranch] = await Promise.all([
    context.can(APP_PERMISSIONS.LEAD_READ),
    context.can(APP_PERMISSIONS.PATIENT_READ),
    context.can(APP_PERMISSIONS.APPOINTMENT_READ),
    context.can(APP_PERMISSIONS.PAYMENT_READ),
    context.can(APP_PERMISSIONS.BRANCH_READ),
  ]);
  let branchIds: readonly number[] | null = null;
  if (!everyBranch) {
    branchIds =
      context.userId === null
        ? []
        : await listVisibleBranchIds({
            organizationId: context.organizationId,
            userId: context.userId,
          });
  }
  return { leads, patients, visits, payments, branchIds };
}

/** Each contact's open lead in the caller's branches — none without `lead:read` (B1-5). */
function readOpenLeads({
  ids,
  access,
  context,
}: {
  ids: readonly string[];
  access: ContactRecordAccess;
  context: BaseRecordWriteContext;
}) {
  return access.leads
    ? leadsRepository.findOpenLeadsOfContacts(ids, context.organizationId, access.branchIds)
    : Promise.resolve(
        new Map<string, { id: string; status: string; owner_membership_id: string | null }>(),
      );
}

/** Each contact's last and next visit in the caller's branches — none without `appointment:read`. */
function readVisits({
  ids,
  access,
  context,
  today,
}: {
  ids: readonly string[];
  access: ContactRecordAccess;
  context: BaseRecordWriteContext;
  today: string;
}) {
  return access.visits
    ? appointmentsRepository.findLastAndNextVisits({
        organizationId: context.organizationId,
        contactPublicIds: ids,
        today,
        branchIds: access.branchIds,
      })
    : Promise.resolve({
        last: new Map<string, ContactVisit>(),
        next: new Map<string, ContactVisit>(),
      });
}

/**
 * Adds what a contact reads of the records about it to a page (4.A.6): its open lead (#131), its
 * patient file (or the one removed last), its last and next visit (#132) and what is left of its
 * advances (`advance_total`, bug 151) — one read each, each only as far as the caller may read it
 * (B1-5) — and its `age` on the organization's today (AG3).
 */
async function decorateContacts({
  repository,
  outputs,
  context,
}: {
  repository: ContactsRepository;
  outputs: Record<string, unknown>[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const ids = outputs.map((output) => String(output.id));
  const access = await contactRecordAccess(context);
  const openLeads = await readOpenLeads({ ids, access, context });
  const patientFiles = access.patients
    ? await repository.findPatientFiles(ids, context.organizationId)
    : new Map<string, { id: string; patient_number: number }>();
  const removedFiles = access.patients
    ? await repository.findRemovedPatientFiles(
        ids.filter((id) => !patientFiles.has(id)),
        context.organizationId,
      )
    : new Map<string, { id: string; patient_number: number }>();
  const today = await organizationToday(context);
  const visits = await readVisits({ ids, access, context, today });
  // Bug 151: what is left of the contact's advances — null without payment:read
  const advances = access.payments
    ? await paymentsRepository.sumAdvanceLeftOfContacts({
        organizationId: context.organizationId,
        contactPublicIds: ids,
        branchIds: access.branchIds,
      })
    : null;
  for (const output of outputs) {
    const id = String(output.id);
    const lead = openLeads.get(id);
    const patientFile = patientFiles.get(id);
    output.open_lead_id = lead?.id ?? null;
    output.open_lead_status = lead?.status ?? null;
    output.patient_id = patientFile?.id ?? null;
    output.patient_number = patientFile?.patient_number ?? null;
    output.removed_patient_id = removedFiles.get(id)?.id ?? null;
    output.removed_patient_number = removedFiles.get(id)?.patient_number ?? null;
    output.last_visit_on = visits.last.get(id)?.appointment_date ?? null;
    output.next_visit_on = visits.next.get(id)?.appointment_date ?? null;
    output.advance_total = advances === null ? null : (advances.get(id) ?? 0);
    output.age =
      typeof output.date_of_birth === 'string'
        ? wholeYearsBetweenCalendarDates({ from: output.date_of_birth, to: today })
        : null;
  }
}

/**
 * The hover card (route 7): the contact (no `phones`) plus its open lead, patient file and the next
 * and last appointment — each only as far as the caller may read it: the lead for `lead:read`, the
 * file for `patient:read`, the appointments for `appointment:read` (D61), the lead and the
 * appointments in the caller's branches (B1-5).
 */
async function previewContact({
  repository,
  existing,
  present,
  context,
}: Pick<BaseRecordActionInput, 'existing' | 'present' | 'context'> & {
  repository: ContactsRepository;
}): Promise<ContactPreviewOutput> {
  const [contact] = (await present([existing])) as ContactPreviewOutput[];
  const ids = [existing.public_id];
  const access = await contactRecordAccess(context);
  const openLead = (await readOpenLeads({ ids, access, context })).get(existing.public_id);
  const patientFile = access.patients
    ? (await repository.findPatientFiles(ids, context.organizationId)).get(existing.public_id)
    : undefined;
  const visits = await readVisits({
    ids,
    access,
    context,
    today: await organizationToday(context),
  });
  const appointmentOf = (visit: ContactVisit | undefined) =>
    visit
      ? {
          id: visit.id,
          appointment_date: visit.appointment_date,
          start_time: visit.start_time,
          service_label: visit.service_label,
          status: visit.status,
        }
      : null;
  return {
    ...contact!,
    open_lead: openLead ?? null,
    patient: patientFile ?? null,
    next_appointment: appointmentOf(visits.next.get(existing.public_id)),
    last_appointment: appointmentOf(visits.last.get(existing.public_id)),
  } satisfies ContactPreviewOutput;
}

/**
 * The contacts rules (launch ROUTE #129, routes-final 4.A): the primary number's copy, the
 * household and its numbers (CT2, CT3), the numbers' soft delete with their contact, a typed age
 * (AG2), and the preview (route 7).
 *
 * @remarks
 * - **Algorithm:** a write's `phones` sets `primary_phone`. A named household is the household of
 *   the contact named (its first contact), `null` on a `PATCH` = the contact's own. Before a write
 *   that changes the numbers or the household — and before a restore — the numbers are checked
 *   against the live numbers of other households, so the clash names the contact holding it
 *   (`findPhoneClash`); the exclusion constraint backs the check up. A delete marks the numbers
 *   deleted with the contact (they leave the exclusion), a restore clears them.
 * - **Failure modes:** `ConflictError` (409 `contact_phone_exists`) for a number on another
 *   household; `ValidationError` (400 `household_contact_id`) for moving the first contact of a
 *   household that holds others (they would point at a contact of another household).
 *   A contact a live lead, patient file or appointment points at cannot be removed
 *   (`contact_in_use`, CT7); the open lead (#131), the patient file and the last and next visit
 *   (#132) are read per page, with the `age` on the organization's today (AG3); the preview's
 *   appointments only for `appointment:read` holders. A typed `age` writes an approximate
 *   `date_of_birth` and its flag (AG2).
 * - **Notes:** a patient file points at its contact once a check-in opens it (#132, D68); every
 *   file does once #133 rebuilds the patient file.
 */
export function createContactsRules(repository: ContactsRepository): BaseRecordRules {
  /** The household a named contact belongs to — its first contact. */
  const householdOf = async (contactId: number): Promise<number> => {
    const named = await repository.findById(contactId);
    return (named?.household_contact_id as number | undefined) ?? contactId;
  };

  /** The live numbers a contact holds now. */
  const numbersOf = async (contactId: number): Promise<string[]> => {
    const rows = await listChildRows({ child: CONTACT_PHONES_CHILD, ownerIds: [contactId] });
    return (rows.get(contactId) ?? []).map((row) => row.phone as string);
  };

  /** Refuses numbers that sit on a live contact of another household (CT3). */
  const assertPhonesFree = async (options: {
    organizationId: number;
    phones: readonly string[];
    householdContactId: number | null;
    contactId: number | null;
  }): Promise<void> => {
    const clash = await repository.findPhoneClash(options);
    if (clash) throw contactPhoneExistsError(clash);
  };

  /** The household an update moves the contact to — undefined when it stays. */
  const householdMove = async ({
    values,
    existing,
  }: {
    values: Record<string, unknown>;
    existing: BaseRecordRow;
  }): Promise<number | undefined> => {
    if (!('household_contact_id' in values)) return undefined;
    const named = values.household_contact_id;
    const target = named === null ? existing.id : await householdOf(named as number);
    if (target === existing.household_contact_id) return undefined;
    const isFirst = existing.household_contact_id === existing.id;
    if (isFirst && (await repository.countHouseholdMembers(existing.id)) > 0) {
      throw fieldValidationError({
        field: 'household_contact_id',
        messageKey: 'errors:validation.contactHouseholdHasMembers',
      });
    }
    return target;
  };

  return {
    prepareCreate: async (values, context) => {
      await applyTypedAge({ values, context });
      const phones = values.phones as ContactPhoneInput[];
      values.primary_phone = primaryPhoneOf(phones);
      if (typeof values.household_contact_id === 'number') {
        values.household_contact_id = await householdOf(values.household_contact_id);
      }
      await assertPhonesFree({
        organizationId: context.organizationId,
        phones: phones.map((entry) => entry.phone),
        householdContactId: (values.household_contact_id as number | undefined) ?? null,
        contactId: null,
      });
    },
    prepareUpdate: async (values, existing, context) => {
      await applyTypedAge({ values, context });
      const target = await householdMove({ values, existing });
      if (target === undefined) delete values.household_contact_id;
      else values.household_contact_id = target;
      const phones = values.phones as ContactPhoneInput[] | undefined;
      if (phones) values.primary_phone = primaryPhoneOf(phones);
      if (phones === undefined && target === undefined) return;
      await assertPhonesFree({
        organizationId: context.organizationId,
        phones: phones ? phones.map((entry) => entry.phone) : await numbersOf(existing.id),
        householdContactId: target ?? (existing.household_contact_id as number),
        contactId: existing.id,
      });
      // A move that also replaces the numbers: the old ones go first, so they never follow the
      // contact into the new household (the exclusion would refuse a number they share there).
      if (phones && target !== undefined) {
        await replaceChildRows({ child: CONTACT_PHONES_CHILD, owner: existing, rows: [] });
      }
    },
    prepareRemove: async (existing, context) => {
      const { organizationId } = context;
      if (await isInUse({ repository, organizationId, contactId: existing.id })) {
        throw new ConflictError('errors:contactInUse').withReason('contact_in_use');
      }
    },
    decorate: (outputs, context) => decorateContacts({ repository, outputs, context }),
    afterWrite: async (row, change, context) => {
      if (change.kind === 'delete') {
        await repository.setPhonesDeletedAt(row.id, row.deleted_at);
      }
      if (change.kind === 'restore') {
        await assertPhonesFree({
          organizationId: context.organizationId,
          phones: await numbersOf(row.id),
          householdContactId: row.household_contact_id as number,
          contactId: row.id,
        });
        await repository.setPhonesDeletedAt(row.id, null);
      }
    },
    views: {
      preview: (input) => previewContact({ ...input, repository }),
    },
  };
}
