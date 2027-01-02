import { and, eq, isNull, sql } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import { BaseRecordRepository } from '@/domains/app/base-record.repository.js';
import { appointments } from '@/domains/app/sub-domains/appointments/appointments.schema.js';
import { contacts } from '@/domains/app/sub-domains/contacts/contacts.schema.js';
import { medical_sales } from '@/domains/app/sub-domains/medical/medical-sales/medical-sales.schema.js';
import { patients } from '@/domains/app/sub-domains/patients/patients.schema.js';
import { PATIENT_PRESCRIPTION_STATUS } from './patient-prescriptions.constants.js';
import { patient_prescriptions } from './patient-prescriptions.schema.js';

/** MDC4: a prescription a live medical sale fills. */
const FILLED = sql`exists (select 1 from ${medical_sales} where ${medical_sales.patient_prescription_id} = ${patient_prescriptions.id} and ${medical_sales.deleted_at} is null)`;

/**
 * Bug 211 (SN4): `q` on the patient's name, email and phones — the patient's contact's
 * `search_text`, the same text the contact, invoice, payment and medical-sale searches read.
 */
const PATIENT_SEARCH_TEXT = sql`(select ${contacts.search_text} from ${contacts} join ${patients} on ${patients.contact_id} = ${contacts.id} where ${patients.id} = ${patient_prescriptions.patient_id})`;

/**
 * Persistence for `app.patient_prescriptions` (launch ROUTE #133, routes-final 7.C) — the shared app
 * record reads and writes on its table: `q` is the prescription number (`RX-500`, `#500`) or the
 * patient's name or mobile (typed any way — `+91 98765 43210`, a leading `0`; bug 211), newest
 * first or by prescription date; the derived filter `is_filled` (a live medical sale fills it — the
 * pharmacy queue, MDC4). A deleted patient's leave every list with the file.
 */
export class PatientPrescriptionsRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: patient_prescriptions,
      entity: 'patientPrescription',
      listedWith: { column: 'patient_id', table: patients },
      searchColumns: [],
      searchExpressions: [PATIENT_SEARCH_TEXT],
      searchReadsTypedNumbers: true,
      numberColumn: 'prescription_number',
      sortColumns: { created_at: 'created_at', prescription_date: 'text' },
      derivedFilters: {
        is_filled: (value) => (value === true ? FILLED : sql`not ${FILLED}`),
      },
      defaultSort: 'created_at',
      defaultOrder: 'desc',
    });
  }

  /**
   * Whether the appointment has a prescription to fill (VC20, bug 189): a live, approved
   * prescription of this appointment that no live medical sale fills yet — the checkout's Pharmacy
   * or Complete. A yes or no only: no clinical field leaves this read. A deleted patient file's
   * prescriptions leave the pharmacy queue with the file, so they do not count.
   */
  async hasPrescriptionToFill({
    organizationId,
    appointmentPublicId,
  }: {
    organizationId: number;
    appointmentPublicId: string;
  }): Promise<boolean> {
    const rows = await getRequestDatabase()
      .select({ id: patient_prescriptions.id })
      .from(patient_prescriptions)
      .innerJoin(
        appointments,
        and(
          eq(appointments.organization_id, patient_prescriptions.organization_id),
          eq(appointments.id, patient_prescriptions.appointment_id),
        ),
      )
      .innerJoin(
        patients,
        and(
          eq(patients.organization_id, patient_prescriptions.organization_id),
          eq(patients.id, patient_prescriptions.patient_id),
        ),
      )
      .where(
        and(
          eq(patient_prescriptions.organization_id, organizationId),
          eq(appointments.public_id, appointmentPublicId),
          eq(patient_prescriptions.status, PATIENT_PRESCRIPTION_STATUS.APPROVED),
          isNull(patient_prescriptions.deleted_at),
          isNull(patients.deleted_at),
          sql`not ${FILLED}`,
        ),
      )
      .limit(1);
    return rows.length > 0;
  }
}
