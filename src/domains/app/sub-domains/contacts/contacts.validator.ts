import type { BaseRecordListInput } from '@/domains/app/base-record.types.js';
import { fieldValidationError, type ValidationError } from '@/shared/errors/index.js';
import { parseWithSchema } from '@/shared/utils/validation/parse-with-schema.util.js';
import { splitRecordIds } from '@/shared/utils/validation/record-fields.util.js';
import {
  foldDigits,
  foldTypedNumber,
  phoneQueryDigits,
} from '@/shared/utils/text/typed-search.util.js';
import { PATIENT_NUMBER_PREFIX } from '@/domains/app/sub-domains/patients/patients.constants.js';
import {
  CreateContactDto,
  type CreateContactInput,
  listContactsQueryDto,
  UpdateContactDto,
  type UpdateContactInput,
} from './contacts.dto.js';

/**
 * A whole contact number: `C-12345`, `c12345` (CT9) — never `#12345`, which every screen shows for
 * a patient's or a lead's number (SHELL-M1, D81).
 */
const CONTACT_NUMBER_QUERY = /^c-?\s*0*(\d{1,9})$/i;
/** A whole record number: `#2371` (a patient's, a lead's, an appointment's). */
const RECORD_NUMBER_QUERY = /^#\s*0*(\d{1,9})$/;

/** What follows a number's display prefix: `-0412`, ` 412`. */
const PREFIXED_NUMBER_DIGITS = /^-?\s*0*(\d{1,9})$/;

/**
 * The digits of a whole number shown with its display `prefix` — `PT-0412`, `pt 412` (SHELL-M1,
 * D81) — or undefined. The prefix is compared as text, never built into a pattern.
 */
function prefixedNumberDigits(options: { query: string; prefix: string }): string | undefined {
  const { query, prefix } = options;
  if (query.slice(0, prefix.length).toLowerCase() !== prefix.toLowerCase()) return undefined;
  return PREFIXED_NUMBER_DIGITS.exec(query.slice(prefix.length))?.[1];
}
/** The fewest letters a name search takes — the trigram index needs three (CT9). */
const NAME_QUERY_MIN_LENGTH = 3;
/** The fewest digits a number search takes (CT9). */
const PHONE_QUERY_MIN_DIGITS = 4;

/**
 * How a `q` reads: a whole contact number, a record number (a patient's or a lead's), a patient
 * number, the digits of a number, or text.
 */
type ContactSearch =
  | { kind: 'contact_number'; contactNumber: number }
  | { kind: 'record_number'; recordNumber: number }
  | { kind: 'patient_number'; patientNumber: number }
  | { kind: 'text'; q: string }
  | { kind: 'none' };

/** The 400 for a `q` too short to search (CT9) — the contact search and the lead search (L7). */
function searchTooShortError(): ValidationError {
  return fieldValidationError({
    field: 'q',
    messageKey: 'errors:validation.contactSearchTooShort',
  });
}

/**
 * Whether a typed number is long enough to search (CT9): 4 or more digits — or, in Arabic or Hindi
 * digits, any text long enough for a name, which may hold them.
 */
function isSearchableNumber(options: { q: string; digits: string }): boolean {
  const { q, digits } = options;
  if (digits.length >= PHONE_QUERY_MIN_DIGITS) return true;
  return q !== foldDigits(q) && q.length >= NAME_QUERY_MIN_LENGTH;
}

/** A bare number short enough to be a record number. */
const BARE_NUMBER_QUERY = /^\s*0*(\d{1,9})\s*$/;

/** An age filter of a list of people (AG4): whole years, inclusive; either bound may be open. */
export interface ContactAgeRange {
  from?: number | undefined;
  to?: number | undefined;
}

/** The age filter of a list query (`age_from` / `age_to`, AG4) — undefined when neither is set. */
export function readContactAgeRange(query: {
  age_from?: number | undefined;
  age_to?: number | undefined;
}): ContactAgeRange | undefined {
  if (query.age_from === undefined && query.age_to === undefined) return undefined;
  return { from: query.age_from, to: query.age_to };
}

/**
 * How a list of records about a contact reads `q` (leads L7, appointments 6.8): the contact's search
 * text (its rules — CT9), a contact number (`C-12345`) and the record's own number (`#2371`) — a
 * plain number may be a record number and a phone's digits at once.
 */
export interface ContactLinkedSearch {
  /** As typed — the contact's search text holds it (3+ letters, or 4+ digits of a number). */
  text?: string | undefined;
  contactNumber?: number | undefined;
  recordNumber?: number | undefined;
}

/**
 * Reads a `q` of a list about a contact (L7, 6.8, P9): `#2371` is the record's number — and so is
 * `PT-0412` when the record shows one with a `recordPrefix` (`PT`); `C-12345` the contact number; a
 * typed number is the contact's digits (4 or more) and — when it could be one — the record number
 * too; anything else is the contact's text, 3 or more characters (400 `q` otherwise), every word of
 * which the contact's search text must hold. The text stays as typed: the search condition reads
 * the numbers and handles in it (`typed-search.util.ts`).
 */
export function readContactLinkedSearch({
  q,
  options = {},
}: {
  q: string | undefined;
  options?: { recordPrefix?: string } | undefined;
}): ContactLinkedSearch | undefined {
  if (q === undefined) return undefined;
  const typedNumber = foldTypedNumber(q);
  const prefixed =
    options.recordPrefix === undefined
      ? undefined
      : prefixedNumberDigits({ query: typedNumber, prefix: options.recordPrefix });
  const recordNumber = prefixed ?? RECORD_NUMBER_QUERY.exec(typedNumber)?.[1];
  if (recordNumber !== undefined) return { recordNumber: Number(recordNumber) };
  const contactNumber = CONTACT_NUMBER_QUERY.exec(typedNumber)?.[1];
  if (contactNumber !== undefined) return { contactNumber: Number(contactNumber) };
  const digits = phoneQueryDigits(q);
  if (digits !== undefined) {
    const bare = BARE_NUMBER_QUERY.exec(typedNumber)?.[1];
    const isSearchable = isSearchableNumber({ q, digits });
    if (!isSearchable && bare === undefined) throw searchTooShortError();
    return {
      text: isSearchable ? q : undefined,
      recordNumber: bare === undefined ? undefined : Number(bare),
    };
  }
  if (q.length < NAME_QUERY_MIN_LENGTH) throw searchTooShortError();
  return { text: q };
}

/**
 * Reads a contact search (CT9, SHELL-M1): a whole contact number (`C-12345`) is an exact match;
 * `#2371` is the number of the person's patient file or of their lead, and `PT-0412` the patient
 * number; a typed number needs 4 or more digits; anything else is text, 3 or more characters. Both
 * go on as typed: the repository matches each word (NS5), a number by its digits (NS6).
 */
function readContactSearch(q: string | undefined): ContactSearch {
  if (q === undefined) return { kind: 'none' };
  const typedNumber = foldTypedNumber(q);
  const contactNumber = CONTACT_NUMBER_QUERY.exec(typedNumber)?.[1];
  if (contactNumber !== undefined)
    return { kind: 'contact_number', contactNumber: Number(contactNumber) };
  const recordNumber = RECORD_NUMBER_QUERY.exec(typedNumber)?.[1];
  if (recordNumber !== undefined)
    return { kind: 'record_number', recordNumber: Number(recordNumber) };
  const patientNumber = prefixedNumberDigits({ query: typedNumber, prefix: PATIENT_NUMBER_PREFIX });
  if (patientNumber !== undefined)
    return { kind: 'patient_number', patientNumber: Number(patientNumber) };
  const digits = phoneQueryDigits(q);
  if (digits !== undefined) {
    if (!isSearchableNumber({ q, digits })) throw searchTooShortError();
    return { kind: 'text', q };
  }
  if (q.length < NAME_QUERY_MIN_LENGTH) throw searchTooShortError();
  return { kind: 'text', q };
}

/** Parses a contact create body; throws `ValidationError` naming each bad field. */
export function validateCreateContact(data: unknown): CreateContactInput {
  return parseWithSchema({ schema: CreateContactDto, data });
}

/** Parses a contact update body; throws `ValidationError` naming each bad field. */
export function validateUpdateContact(data: unknown): UpdateContactInput {
  return parseWithSchema({ schema: UpdateContactDto, data });
}

/**
 * Parses the `GET /app/contacts` query into a list input (routes-final 4.A.8 #1): a whole contact
 * number becomes an exact match, a record number (`#2371`) or a patient number (`PT-0412`) the
 * derived `record_number` / `patient_number` filter (SHELL-M1), a text or number search ranks the
 * best match first under the default name sort (`match`), and the filters map to columns, links and
 * derived conditions.
 */
export function validateListContactsQuery(data: unknown): BaseRecordListInput {
  const query = parseWithSchema({ schema: listContactsQueryDto, data });
  const search = readContactSearch(query.q);
  const ids = splitRecordIds(query.ids);
  const ranksMatches =
    search.kind === 'text' && (query.sort ?? 'name') === 'name' && query.order !== 'desc';
  return {
    after: query.after,
    limit: query.limit,
    q: search.kind === 'text' ? search.q : undefined,
    sort: ranksMatches ? 'match' : query.sort,
    order: query.order,
    equals: {
      contact_number: search.kind === 'contact_number' ? search.contactNumber : undefined,
      public_id: ids.length > 0 ? ids : undefined,
    },
    referenceEquals: {
      household_contact_id: query.household_contact_id,
    },
    linkEquals: {
      member_membership_ids: query.member_membership_id,
    },
    derived: {
      record_number: search.kind === 'record_number' ? search.recordNumber : undefined,
      patient_number: search.kind === 'patient_number' ? search.patientNumber : undefined,
      phone: query.phone,
      is_awaiting_reply:
        query.is_awaiting_reply === undefined ? undefined : query.is_awaiting_reply === 'true',
      preference_tags: query.preference_tags?.split(','),
      is_patient: query.is_patient === undefined ? undefined : query.is_patient === 'true',
      has_open_lead: query.has_open_lead === undefined ? undefined : query.has_open_lead === 'true',
      // A flag here; ContactsService.list turns it into the caller's ContactOpenableFilter (#170)
      is_openable: query.is_openable === undefined ? undefined : query.is_openable === 'true',
      age: readContactAgeRange(query),
    },
    ranges: {
      created_at: {
        from: query.created_from === undefined ? undefined : new Date(query.created_from),
        to: query.created_to === undefined ? undefined : new Date(query.created_to),
      },
    },
  };
}
