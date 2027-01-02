import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';
import type { BaseRecordReferenceLookup } from '@/domains/app/base-record.types.js';
import { PATIENT_OFFERING_STATUS } from './patient-offerings.constants.js';
import type { PatientOfferingOutput } from './patient-offerings.types.js';

/**
 * Shapes an `app.patient_offerings` row as the API returns it (routes-final 7.L.6). The offering's
 * name (as its invoice line sold it), the invoice (through its line), `is_package` (what its line sold) and an expired `status` (the
 * organization's today) are the rules' `decorate` — here the status knows only whether a session is
 * left. `sessions_cancelled` is what refunds took off `sessions_total` (bug 145, RC6): a package
 * cancelled in full reads 0 left and `used_up`.
 */
export function serializePatientOffering({
  row,
  references,
}: {
  row: BaseRecordRow;
  references: BaseRecordReferenceLookup;
}): PatientOfferingOutput {
  const sessionsTotal = Number(row.sessions_total);
  const sessionsUsed = Number(row.sessions_used);
  return {
    id: row.public_id,
    patient_id: references.publicIdOf({ field: 'patient_id', row }) ?? '',
    offering_id: references.publicIdOf({ field: 'offering_id', row }) ?? '',
    offering_name: '',
    invoice_id: null,
    invoice_item_id: references.publicIdOf({ field: 'invoice_item_id', row }),
    sessions_total: sessionsTotal,
    sessions_used: sessionsUsed,
    sessions_left: sessionsTotal - sessionsUsed,
    sessions_cancelled: Number(row.sessions_cancelled ?? 0),
    is_package: false,
    valid_until: (row.valid_until as string | null) ?? null,
    status:
      sessionsUsed >= sessionsTotal
        ? PATIENT_OFFERING_STATUS.USED_UP
        : PATIENT_OFFERING_STATUS.ACTIVE,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}
