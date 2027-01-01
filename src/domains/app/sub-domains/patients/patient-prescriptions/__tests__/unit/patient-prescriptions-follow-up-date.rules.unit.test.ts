import { describe, expect, it } from 'vitest';
import { assertFollowUpNotBeforeDate } from '@/domains/app/sub-domains/patients/patient-prescriptions/patient-prescriptions.rules.js';
import { ValidationError } from '@/shared/errors/index.js';

/** Bug 190: a follow-up before the prescription date is refused; the same day, later or none pass. */
describe('assertFollowUpNotBeforeDate', () => {
  it('refuses a follow-up before the prescription date on follow_up_date', () => {
    let caught: unknown;
    try {
      assertFollowUpNotBeforeDate({ prescriptionDate: '2027-01-01', followUpDate: '2026-12-20' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ValidationError);
    expect(caught).toMatchObject({
      errors: [
        { field: 'follow_up_date', messageKey: 'errors:validation.prescriptionFollowUpBeforeDate' },
      ],
    });
  });

  it('passes the same day, a later day and no follow-up', () => {
    for (const followUpDate of ['2027-01-01', '2027-01-15', null, undefined]) {
      expect(() =>
        assertFollowUpNotBeforeDate({ prescriptionDate: '2027-01-01', followUpDate }),
      ).not.toThrow();
    }
  });
});
