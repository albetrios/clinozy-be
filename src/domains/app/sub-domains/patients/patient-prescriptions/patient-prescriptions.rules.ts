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
 * Every line's `medicine_id` is a live medicine of the organization (P15) — else a 400 on `items`
 * naming the line. A line `kept` from the saved record keeps its medicine, deleted since or not: a
 * reference is checked when it is set — one more line of it is a new one. Shared by prescriptions and kits.
 */
export async function assertLineMedicinesLive(options: {
  items: unknown;
  /** The saved record's lines, on a change. */
  kept?: unknown;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (!Array.isArray(options.items)) return;
  const lines = options.items as PatientPrescriptionLine[];
  const isKept = takeAsListed(
    Array.isArray(options.kept)
      ? (options.kept as PatientPrescriptionLine[]).map((line) => line.medicine_id)
      : [],
  );
  const named = lines.flatMap((line) => (line.medicine_id ? [line.medicine_id] : []));
  const live = await resolveRecordIds({
    table: medicines,
    organizationId: options.context.organizationId,
    publicIds: named,
  });
  lines.forEach((line, index) => {
    if (line.medicine_id && !live.has(line.medicine_id) && !isKept(line.medicine_id)) {
      throw fieldValidationError({
        field: 'items',
        messageKey: 'errors:validation.prescriptionMedicineNotLive',
        messageParams: { line: index + 1 },
      });
    }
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
 * then final; lines name live medicines; the visit is the patient's; approving shows in the
 * contact's activity.
 *
 * @remarks
 * - **Algorithm:** a create or change checks each line's medicine (P15) and the visit (TR3); a
 *   `PATCH` or `DELETE` of an approved prescription is refused (P15). `approve` needs at least one
 *   line and records the caller's membership as the approver (a caller who is not a member is a
 *   403); after it a `system` entry linked to the prescription joins the contact's activity —
 *   shown only to `patient_prescription:read` holders (7.10, M10). Every read names the patient
 *   (`patient` — number, contact, name; MD29).
 * - **Failure modes:** `ConflictError` `prescription_approved`; `ValidationError` on `items` or
 *   `appointment_id`; `ForbiddenError` `not_a_member`.
 */
export const patientPrescriptionsRules: BaseRecordRules = {
  prepareCreate: async (values, context) => {
    await assertLineMedicinesLive({ items: values.items, context });
    await assertAppointmentOfPatient({
      appointmentId: values.appointment_id,
      patientId: values.patient_id as number,
    });
  },
  prepareUpdate: async (values, existing, context) => {
    if (existing.status === PATIENT_PRESCRIPTION_STATUS.APPROVED) throw prescriptionApprovedError();
    await assertLineMedicinesLive({ items: values.items, kept: existing.items, context });
    if ('items' in values) {
      values.items = keepUnnamedDays({ items: values.items, kept: existing.items });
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
    const membershipId = await findMembershipIdOfUser({
      organizationId: context.organizationId,
      userId: context.userId,
    });
    if (membershipId === null) {
      throw new ForbiddenError('errors:forbidden').withReason('not_a_member');
    }
    values.approved_by_membership_id = membershipId;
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
