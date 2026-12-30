import { describe, expect, it } from 'vitest';
import { ValidationError } from '@/shared/errors/index.js';
import {
  readContactLinkedSearch,
  validateCreateContact,
  validateListContactsQuery,
  validateUpdateContact,
} from '@/domains/app/sub-domains/contacts/contacts.validator.js';

/**
 * How `GET /app/contacts` reads `q` (CT9, SHELL-M1 — launch ROUTE #155, D81): `C-n` is the contact
 * number, `#n` the number of the person's patient file or lead, `PT-n` the patient number; numbers
 * and text keep their rules. Pinned on the list input the repository receives.
 */
describe('contacts.validator — the contact search', () => {
  it('reads C-n as the contact number, in each way it is typed', () => {
    for (const q of ['C-12', 'c12', 'c 0012', 'C-0012']) {
      const input = validateListContactsQuery({ q });
      expect(input.equals?.contact_number, q).toBe(12);
      expect(input.q, q).toBeUndefined();
      expect(input.derived?.record_number, q).toBeUndefined();
      expect(input.derived?.patient_number, q).toBeUndefined();
    }
  });

  it('reads #n as a patient or lead number, never the contact number (SHELL-M1)', () => {
    for (const q of ['#3', '# 3', '#0003']) {
      const input = validateListContactsQuery({ q });
      expect(input.derived?.record_number, q).toBe(3);
      expect(input.derived?.patient_number, q).toBeUndefined();
      expect(input.equals?.contact_number, q).toBeUndefined();
      expect(input.q, q).toBeUndefined();
    }
  });

  it('reads PT-n as the patient number only', () => {
    for (const q of ['PT-412', 'pt412', 'Pt 0412']) {
      const input = validateListContactsQuery({ q });
      expect(input.derived?.patient_number, q).toBe(412);
      expect(input.derived?.record_number, q).toBeUndefined();
      expect(input.equals?.contact_number, q).toBeUndefined();
      expect(input.q, q).toBeUndefined();
    }
  });

  it('keeps the name sort (no best-match rank) for a number search', () => {
    expect(validateListContactsQuery({ q: '#3' }).sort).toBeUndefined();
    expect(validateListContactsQuery({ q: 'PT-3' }).sort).toBeUndefined();
    expect(validateListContactsQuery({ q: 'riya' }).sort).toBe('match');
  });

  it('keeps text and typed numbers as the search text, as typed', () => {
    for (const q of ['riya', '+91 98765 43210', 'pta', 'Meera +91 98250-11241']) {
      expect(validateListContactsQuery({ q }).q, q).toBe(q);
      expect(validateListContactsQuery({ q }).sort, q).toBe('match');
    }
  });

  it('keeps a handle and an email with their numbers and dots', () => {
    for (const q of ['@kavya.12.05', 'kavya.12.05', 'meera.12.05@example.com', 'dr_24.07']) {
      expect(validateListContactsQuery({ q }).q, q).toBe(q);
      expect(readContactLinkedSearch({ q }), q).toEqual({ text: q });
    }
  });

  it('reads a number typed in Arabic or Hindi digits, and a name of three such digits', () => {
    expect(readContactLinkedSearch({ q: '٢٣٧١' })).toEqual({ text: '٢٣٧١', recordNumber: 2371 });
    expect(readContactLinkedSearch({ q: '१२३' })).toEqual({ text: '१२३', recordNumber: 123 });
    expect(validateListContactsQuery({ q: '۱۲۳' }).q).toBe('۱۲۳');
    expect(() => validateListContactsQuery({ q: '۱۲' })).toThrow(ValidationError);
  });

  it('reads a record number in Arabic or Hindi digits, or with a typographic dash', () => {
    expect(validateListContactsQuery({ q: 'C-३७' }).equals?.contact_number).toBe(37);
    expect(validateListContactsQuery({ q: '#٢٢' }).derived?.record_number).toBe(22);
    expect(validateListContactsQuery({ q: 'PT\u2013२२' }).derived?.patient_number).toBe(22);
    expect(readContactLinkedSearch({ q: '#२२' })).toEqual({ recordNumber: 22 });
    expect(readContactLinkedSearch({ q: 'C-३७' })).toEqual({ contactNumber: 37 });
    expect(readContactLinkedSearch({ q: 'PT-२२', options: { recordPrefix: 'PT' } })).toEqual({
      recordNumber: 22,
    });
  });

  it('refuses a search too short to read (400 q)', () => {
    for (const q of ['ri', '981', '#']) {
      expect(() => validateListContactsQuery({ q }), q).toThrow(ValidationError);
    }
  });

  it('leaves the search out without q', () => {
    const input = validateListContactsQuery({});
    expect(input.q).toBeUndefined();
    expect(input.derived?.record_number).toBeUndefined();
    expect(input.derived?.patient_number).toBeUndefined();
    expect(input.equals?.contact_number).toBeUndefined();
  });
});

describe('contacts.validator — a list about a contact (leads L7, patients P9)', () => {
  it('keeps #n as the record number and C-n as the contact number', () => {
    expect(readContactLinkedSearch({ q: '#2371' })).toEqual({ recordNumber: 2371 });
    expect(readContactLinkedSearch({ q: 'C-12' })).toEqual({ contactNumber: 12 });
  });

  it('reads the record prefix when the list has one', () => {
    expect(readContactLinkedSearch({ q: 'PT-0412', options: { recordPrefix: 'PT' } })).toEqual({
      recordNumber: 412,
    });
    expect(readContactLinkedSearch({ q: 'PT-0412' })).toEqual({ text: 'PT-0412' });
  });

  it('keeps a number inside a text as typed, for the search condition to read (NS6)', () => {
    for (const q of ['Meera +91 98250-11241', 'iyer meera', '098250 11241']) {
      expect(readContactLinkedSearch({ q }), q).toEqual({ text: q });
    }
  });
});

/** A typed age instead of a birth date, and the age filters (feat-approximate-age AG1, AG4). */
describe('contacts.validator — age', () => {
  const body = { first_name: 'Asha', phones: [{ phone: '+919825000001', is_primary: true }] };

  it('takes an age of 0–120 whole years instead of a birth date', () => {
    expect(validateCreateContact({ ...body, age: 0 }).age).toBe(0);
    expect(validateCreateContact({ ...body, age: 120 }).age).toBe(120);
    for (const age of [-1, 121, 3.5, '34']) {
      expect(() => validateCreateContact({ ...body, age }), String(age)).toThrow(ValidationError);
    }
  });

  it('refuses an age and a birth date in one body', () => {
    expect(() => validateCreateContact({ ...body, age: 34, date_of_birth: '1992-01-01' })).toThrow(
      ValidationError,
    );
    expect(() => validateUpdateContact({ age: 34, date_of_birth: null })).toThrow(ValidationError);
    expect(validateUpdateContact({ age: 34 }).age).toBe(34);
  });

  it('reads age_from / age_to as the age filter, absent when neither is set', () => {
    expect(validateListContactsQuery({ age_from: '30', age_to: '40' }).derived?.age).toEqual({
      from: 30,
      to: 40,
    });
    expect(validateListContactsQuery({ age_to: '29' }).derived?.age).toEqual({
      from: undefined,
      to: 29,
    });
    expect(validateListContactsQuery({}).derived?.age).toBeUndefined();
    expect(() => validateListContactsQuery({ age_from: '121' })).toThrow(ValidationError);
  });
});
