import { BaseRecordController } from '@/domains/app/base-record.controller.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { PatientOfferingSuggestionsService } from './patient-offering-suggestions.service.js';
import type { PatientOfferingSuggestionOutput } from './patient-offering-suggestions.types.js';

/**
 * HTTP handlers for the `patient-offering-suggestions` routes — {@link BaseRecordController} on
 * {@link PatientOfferingSuggestionsService}; a row's `reason` may quote a clinical note (an idea's), so
 * it is `null` to a caller without `patient:clinical_record:read`.
 */
export class PatientOfferingSuggestionsController extends BaseRecordController<PatientOfferingSuggestionOutput> {
  constructor(service: PatientOfferingSuggestionsService) {
    super(service, {
      resource: 'patient_offering_suggestion',
      idParam: 'patient_offering_suggestion_id',
      parentParam: 'patient_id',
      hiddenFields: { reason: APP_PERMISSIONS.PATIENT_CLINICAL_RECORD_READ },
    });
  }
}

/** The `patient-offering-suggestions` controller the routes register. */
export function createPatientOfferingSuggestionsController(
  service: PatientOfferingSuggestionsService,
): PatientOfferingSuggestionsController {
  return new PatientOfferingSuggestionsController(service);
}
