import { sql } from 'drizzle-orm';
import { BaseRecordRepository } from '@/domains/app/base-record.repository.js';
import { contacts } from '@/domains/app/sub-domains/contacts/contacts.schema.js';
import { medical_sales } from '@/domains/app/sub-domains/medical/medical-sales/medical-sales.schema.js';
import { patients } from '@/domains/app/sub-domains/patients/patients.schema.js';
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
}
