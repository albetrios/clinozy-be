import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';

/** Permission codes the upload domain checks against organization role grants. */
export const UPLOAD_PERMISSIONS = {
  UPLOAD_MANAGE: 'upload:manage',
} as const;

/**
 * What lets a member send an organization file without `upload:manage`: every code of ONE entry —
 * what a record that takes files asks for on the route that adds one.
 *
 * @remarks
 * - **Notes:** each entry mirrors its route's preHandlers — a patient photo or report
 *   (`patient-images`, `patient-reports`), a patient review, a payment, a contact message. A new
 *   record that takes uploaded files adds its codes here, or its members cannot send them
 *   (`upload-record-file-codes.policy.unit.test.ts` compares the two).
 */
export const RECORD_FILE_WRITER_CODES: readonly (readonly string[])[] = [
  [APP_PERMISSIONS.PATIENT_UPDATE, APP_PERMISSIONS.PATIENT_CLINICAL_RECORD_READ],
  [APP_PERMISSIONS.PATIENT_REVIEW_CREATE],
  [APP_PERMISSIONS.PATIENT_REVIEW_UPDATE],
  [APP_PERMISSIONS.PAYMENT_CREATE],
  [APP_PERMISSIONS.PAYMENT_UPDATE],
  [APP_PERMISSIONS.CONTACT_ACTIVITY_CREATE],
  [APP_PERMISSIONS.CONTACT_ACTIVITY_UPDATE],
];
