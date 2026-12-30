import type { PatientFeedbackActionOutput } from '@/domains/app/sub-domains/patients/patient-feedback-actions/patient-feedback-actions.types.js';

/**
 * A check-in as the API returns it (launch ROUTE #134, routes-final 7.I.6): how a patient is doing.
 *
 * @remarks
 * - **Notes:** `score_change` is against the patient's previous check-in (the ▲▼ trend, TR9);
 *   `next_offering_ids` are read back from the plan rows it created (TR10); `needs_action` = feel
 *   `worse` or a score ≤ 4 with no feedback action; `actions` newest first (TR12).
 */
export interface PatientCheckInOutput {
  id: string;
  patient_id: string;
  appointment_id: string | null;
  patient_treatment_id: string | null;
  /** Clinical text — null to a caller who may not see a patient's medical details (B1-1), like the three below */
  context: string | null;
  feel: string;
  score: number;
  score_change: number | null;
  followed: string | null;
  followed_note: string | null;
  current_state: string | null;
  next_plan: string | null;
  next_offering_ids: string[];
  check_in_date: string;
  needs_action: boolean;
  actions: PatientFeedbackActionOutput[];
  created_at: string;
  updated_at: string;
}

/** A check-in as its create answers it: also what the plan already held (TR10). */
export interface PatientCheckInCreateOutput extends PatientCheckInOutput {
  /** The asked `next_offering_ids` the plan already held, so none was planned again */
  held_offering_ids: string[];
}
