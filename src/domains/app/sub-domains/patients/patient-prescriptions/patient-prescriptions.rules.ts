import { findMembershipIdOfUser, resolveRecordIds } from '@/domains/app/base-record.repository.js';
import type { BaseRecordRules, BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { medicines } from '@/domains/app/sub-domains/medical/medicines/medicines.schema.js';
import { PatientsRepository } from '@/domains/app/sub-domains/patients/patients.repository.js';
import {
  assertAppointmentOfPatient,
  writePatientFileActivity,
} from '@/domains/app/sub-domains/patients/patients.rules.js';
import { ConflictError, fieldValidationError, ForbiddenError } from '@/shared/errors/index.js';
import { takeAsListed } from '@/shared/utils/validation/record-fields.util.js';
import { PATIENT_PRESCRIPTION_STATUS } from './patient-prescriptions.constants.js';
import type { PatientPrescriptionLine } from './patient-prescriptions.dto.js';

const patientsRepository = new PatientsRepository();

/** The action that makes a prescription final (P15). */
const APPROVE = 'approve';

/** The 409 of a change to an approved prescription (P15). */
function prescriptionApprovedError(): ConflictError {
  return new ConflictError('errors:prescriptionApproved').withReason('prescription_approved');
}

/**
 * A prescription's or a kit's lines as they are saved (P15): a line's `medicine_id` is a live
 * medicine of the organization, or the line becomes an outside one — `medicine_id` null, its
 * written name, doses and remarks kept — when the medicine is one of the organization's deleted
 * since the screen read it (Repeat last Rx, an open draft, Copy prescription, a saved kit — bug #97).
 * Any other id is a 400 on `items` naming the line. Shared by prescriptions and kits.
 *
 * @remarks
 * - **Algorithm:** one read of the named ids among the organization's medicines, deleted ones
 *   included; a live one stays linked (the pharmacy can sell it), a deleted one turns outside. A
 *   line `kept` from the saved record whose medicine is gone altogether turns outside too — the
 *   saved line named it, so it was the organization's; one more line of it is a new one.
 * - **Failure modes:** `ValidationError` on `items` (`prescriptionMedicineNotLive`) for an id that
 *   is not the organization's medicine — another clinic's or none.
 */
export async function linesWithLiveMedicines(options: {
  items: unknown;
  /** The saved record's lines, on a change. */
  kept?: unknown;
  context: BaseRecordWriteContext;
}): Promise<unknown> {
  if (!Array.isArray(options.items)) return options.items;
  const lines = options.items as PatientPrescriptionLine[];
  const isKept = takeAsListed(
    Array.isArray(options.kept)
      ? (options.kept as PatientPrescriptionLine[]).map((line) => line.medicine_id)
      : [],
  );
  const named = lines.flatMap((line) => (line.medicine_id ? [line.medicine_id] : []));
  const lookup = { table: medicines, organizationId: options.context.organizationId };
  const live = await resolveRecordIds({ ...lookup, publicIds: named });
  const gone = named.filter((publicId) => !live.has(publicId));
  const ours = await resolveRecordIds({ ...lookup, publicIds: gone, includeDeleted: true });
  return lines.map((line, index) => {
    if (!line.medicine_id || live.has(line.medicine_id)) return line;
    if (ours.has(line.medicine_id) || isKept(line.medicine_id)) {
      return { ...line, medicine_id: null };
    }
    throw fieldValidationError({
      field: 'items',
      messageKey: 'errors:validation.prescriptionMedicineNotLive',
      messageParams: { line: index + 1 },
    });
  });
}

/** The day words a website without the `days` field writes after a number, in its languages. */
const DAY_WORDS: ReadonlySet<string> = new Set(
  'd day days día días dia dias jour jours tag tage tagen giorno giorni din दिन أيام يوم يومًا 일'.split(
    ' ',
  ),
);

/** Chinese and Japanese write no space after the day: "7日朝". */
const DAY_SIGNS: ReadonlySet<string> = new Set(['日', '天']);

/**
 * Whether a note starts with a count of days — "10 days", "10 Tage", "10日" — as a website without
 * the `days` field writes them. "2 tablets after food" is a note, not a count.
 */
function startsWithDays(note: string): boolean {
  const text = note.trimStart().toLowerCase();
  // Arabic writes one and two days in words: يوم واحد, يومان, يومين.
  if (text.startsWith('يوم')) return true;
  const count = /^\d{1,3}/.exec(text)?.[0];
  if (!count) return false;
  const after = text.slice(count.length).trimStart();
  const word = /^[\p{L}\p{M}]+/u.exec(after)?.[0] ?? '';
  return DAY_WORDS.has(word) || DAY_SIGNS.has(after.charAt(0));
}

/**
 * A changed prescription's lines with the days a website tab from before the field could not see:
 * such a tab sends every line without `days`, and would erase them. A line that does not name the
 * key keeps the days of the saved line of the same medicine — unless its note now starts with a
 * count of days, which is that tab's own way to write them. `days: null` clears them.
 */
export function keepUnnamedDays(options: { items: unknown; kept: unknown }): unknown {
  if (!(Array.isArray(options.items) && Array.isArray(options.kept))) return options.items;
  const saved = [...(options.kept as PatientPrescriptionLine[])];
  return (options.items as PatientPrescriptionLine[]).map((line) => {
    const index = saved.findIndex((candidate) => candidate.medicine_name === line.medicine_name);
    const [match] = index === -1 ? [] : saved.splice(index, 1);
    if (line.days !== undefined || !match?.days) return line;
    if (startsWithDays(line.remarks ?? '')) return line;
    return { ...line, days: match.days };
  });
}

/**
 * Refuses a prescription whose follow-up date is before its prescription date (bug 190): a
 * follow-up on the same day or later, or none, passes.
 *
 * @remarks
 * - **Algorithm:** both dates are `YYYY-MM-DD` calendar days, so their text order is their day
 *   order; only a follow-up strictly before the date is refused. The caller passes the effective
 *   pair — the sent value, else the stored one — so a change of either date alone is checked
 *   against the other.
 * - **Failure modes:** `ValidationError` on `follow_up_date` (`prescriptionFollowUpBeforeDate`).
 */
export function assertFollowUpNotBeforeDate(options: {
  prescriptionDate: unknown;
  followUpDate: unknown;
}): void {
  const { prescriptionDate, followUpDate } = options;
  if (typeof prescriptionDate !== 'string' || typeof followUpDate !== 'string') return;
  if (followUpDate >= prescriptionDate) return;
  throw fieldValidationError({
    field: 'follow_up_date',
    messageKey: 'errors:validation.prescriptionFollowUpBeforeDate',
  });
}

/** MD29: each prescription names its patient — "Prescriptions to fill" in one read. */
async function attachPatients({
  outputs,
  organizationId,
}: {
  outputs: Record<string, unknown>[];
  organizationId: number;
}): Promise<void> {
  const summaries = await patientsRepository.findSummaries(
    outputs.map((output) => String(output.patient_id)),
    organizationId,
  );
  for (const output of outputs) {
    output.patient = summaries.get(String(output.patient_id)) ?? null;
  }
}

/**
 * The patient prescription rules (launch ROUTE #133, routes-final 7.C): a draft until approved,
 * then final; lines name live medicines (a deleted one's line saves as outside); the visit is the patient's; approving shows in the
 * contact's activity.
 *
 * @remarks
 * - **Algorithm:** a create or change checks each line's medicine (P15 — a deleted one of the
 *   organization turns the line outside, see {@link linesWithLiveMedicines}), the visit (TR3) and
 *   that the follow-up is not before the prescription date — the sent value of each, else the
 *   stored one; an approval checks the stored pair too (bug 190, {@link assertFollowUpNotBeforeDate}); a
 *   `PATCH` or `DELETE` of an approved prescription is refused (P15). `approve` needs at least one
 *   line and records the caller's membership as the approver (a caller who is not a member is a
 *   403); after it a `system` entry linked to the prescription joins the contact's activity —
 *   shown only to `patient_prescription:read` holders (7.10, M10). Every read names the patient
 *   (`patient` — number, contact, name; MD29).
 * - **Failure modes:** `ConflictError` `prescription_approved`; `ValidationError` on `items`,
 *   `appointment_id` or `follow_up_date`; `ForbiddenError` `not_a_member`.
 */
export const patientPrescriptionsRules: BaseRecordRules = {
  prepareCreate: async (values, context) => {
    if ('items' in values)
      values.items = await linesWithLiveMedicines({ items: values.items, context });
    await assertAppointmentOfPatient({
      appointmentId: values.appointment_id,
      patientId: values.patient_id as number,
    });
    assertFollowUpNotBeforeDate({
      prescriptionDate: values.prescription_date,
      followUpDate: values.follow_up_date,
    });
  },
  prepareUpdate: async (values, existing, context) => {
    if (existing.status === PATIENT_PRESCRIPTION_STATUS.APPROVED) throw prescriptionApprovedError();
    // Every save leaves a valid pair: the sent date, else the stored one (bug 190).
    assertFollowUpNotBeforeDate({
      prescriptionDate: values.prescription_date ?? existing.prescription_date,
      followUpDate: 'follow_up_date' in values ? values.follow_up_date : existing.follow_up_date,
    });
    if ('items' in values) {
      const items = await linesWithLiveMedicines({
        items: values.items,
        kept: existing.items,
        context,
      });
      values.items = keepUnnamedDays({ items, kept: existing.items });
    }
    if ('appointment_id' in values) {
      await assertAppointmentOfPatient({
        appointmentId: values.appointment_id,
        patientId: existing.patient_id as number,
      });
    }
  },
  prepareRemove: (existing) => {
    if (existing.status === PATIENT_PRESCRIPTION_STATUS.APPROVED) throw prescriptionApprovedError();
  },
  prepareTransition: async (action, values, existing, context) => {
    if (action !== APPROVE) return;
    if (!(Array.isArray(existing.items) && existing.items.length > 0)) {
      throw fieldValidationError({
        field: 'items',
        messageKey: 'errors:validation.prescriptionApproveNeedsLines',
      });
    }
    // A draft saved before the rule with its follow-up before its date: the doctor fixes it first.
    assertFollowUpNotBeforeDate({
      prescriptionDate: existing.prescription_date,
      followUpDate: existing.follow_up_date,
    });
    const membershipId = await findMembershipIdOfUser({
      organizationId: context.organizationId,
      userId: context.userId,
    });
    if (membershipId === null) {
      throw new ForbiddenError('errors:forbidden').withReason('not_a_member');
    }
    values.approved_by_membership_id = membershipId;
    // A line of a medicine deleted since the draft was saved turns outside before the record is final (#97).
    values.items = await linesWithLiveMedicines({
      items: existing.items,
      kept: existing.items,
      context,
    });
  },
  decorate: (outputs, context) =>
    attachPatients({ outputs, organizationId: context.organizationId }),
  afterWrite: async (row, change, context) => {
    if (!(change.kind === 'transition' && change.action === APPROVE)) return;
    await writePatientFileActivity({
      context,
      patientId: row.patient_id as number,
      body: `Prescription RX-${row.prescription_number} approved`,
      link: { patient_prescription_id: row.id },
    });
  },
};
