import type { BaseRecordListInput } from '@/domains/app/base-record.types.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import {
  addDaysToCalendarDate,
  queryInstantRange,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  CreatePatientPrescriptionDto,
  type CreatePatientPrescriptionInput,
  listPatientPrescriptionsQueryDto,
  UpdatePatientPrescriptionDto,
  type UpdatePatientPrescriptionInput,
} from './patient-prescriptions.dto.js';

/** Parses a prescription create body; throws `ValidationError` naming each bad field. */
export function validateCreatePatientPrescription(data: unknown): CreatePatientPrescriptionInput {
  return parseWithSchema({ schema: CreatePatientPrescriptionDto, data });
}

/** Parses a prescription update body; throws `ValidationError` naming each bad field. */
export function validateUpdatePatientPrescription(data: unknown): UpdatePatientPrescriptionInput {
  return parseWithSchema({ schema: UpdatePatientPrescriptionDto, data });
}

/**
 * Parses a prescription list query (routes-final 7.C.8 #13, #14): `q` is a prescription number
 * (`RX-500`, `#500`) or the patient's name or mobile (bug 211); the prescription-date range is inclusive of its last day.
 */
export function validateListPatientPrescriptionsQuery(data: unknown): BaseRecordListInput {
  const query = parseWithSchema({ schema: listPatientPrescriptionsQueryDto, data });
  return {
    after: query.after,
    limit: query.limit,
    q: query.q,
    sort: query.sort,
    order: query.order,
    equals: {
      status: query.status,
    },
    derived: {
      is_filled: query.is_filled === undefined ? undefined : query.is_filled === 'true',
    },
    referenceEquals: {
      patient_id: query.patient_id,
      appointment_id: query.appointment_id,
      doctor_membership_id: query.doctor_membership_id,
    },
    ranges: {
      prescription_date: {
        from: query.prescription_date_from,
        to:
          query.prescription_date_to === undefined
            ? undefined
            : addDaysToCalendarDate({ date: query.prescription_date_to, days: 1 }),
      },
      created_at: queryInstantRange({ from: query.created_from, to: query.created_to }),
    },
  };
}
