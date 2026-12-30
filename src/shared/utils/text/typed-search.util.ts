/**
 * How a typed search reads — the one place that decides what is a phone number in a `q`, used by
 * every list that searches people, suppliers and medical reps by their number.
 */

/** The digit scripts read as 0–9: Arabic-Indic, extended Arabic-Indic (Persian, Urdu), Devanagari. */
const TYPED_DIGIT = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F]/g;
/** The zero of each script in {@link TYPED_DIGIT}, highest first; its digits follow it in order. */
const DIGIT_ZEROS = [0x0966, 0x06f0, 0x0660] as const;

/** A typed number: digits with the separators people type (`+91 98765-43210`). */
const PHONE_QUERY = /^[\d\s+().-]+$/;
/** The digits of a full Indian number after its `91` country code or `0` trunk prefix. */
const LOCAL_NUMBER_LENGTH = 10;

/**
 * A typed number standing alone in a text: from the start of a word to the end of a word, only
 * digits and the separators people type. Digits joined to anything else (`kavya.12.05`,
 * `meera.12.05@example.com`, `dr_24`) are part of that word, not a number.
 */
const NUMBER_RUN = /(?<!\S)[+().-]*\d[\d\s().-]*(?!\S)/g;

/** One part of a search: the ways it may be stored, any of which matches — the likeliest first. */
export type SearchTerm = readonly [string, ...string[]];

/** Arabic-Indic, extended Arabic-Indic and Devanagari digits as 0–9; every other character as is. */
export function foldDigits(text: string): string {
  return text.replace(TYPED_DIGIT, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code - (DIGIT_ZEROS.find((zero) => code >= zero) ?? code));
  });
}

/**
 * The digits of a typed number (CT9) — `+91 98765-43210` → `9876543210`, in any script
 * {@link foldDigits} reads: a typed country code (`+91`, even on part of a number) or a full
 * number's `91` / `0` dropped; undefined when `q` is not a typed number.
 */
export function phoneQueryDigits(q: string): string | undefined {
  const folded = foldDigits(q);
  if (!(PHONE_QUERY.test(folded) && /\d/.test(folded))) return undefined;
  const digits = folded.replace(/\D/g, '');
  if (folded.startsWith('+91')) return digits.slice(2);
  if (digits.length > LOCAL_NUMBER_LENGTH && (digits.startsWith('91') || digits.startsWith('0'))) {
    return digits.slice(digits.length - LOCAL_NUMBER_LENGTH);
  }
  return digits;
}

/** The words of a search, split on whitespace, empty ones dropped. */
export function searchWords(q: string): string[] {
  return q.split(/\s+/).filter((word) => word !== '');
}

/**
 * A typed number as its digits, or as typed — a name or a handle may hold it that way (`24 7`,
 * `12.05`, `१२३`). Undefined for a lone country code (`+91`): no digits to look for yet.
 */
function numberTerm(typed: string): SearchTerm | undefined {
  const digits = phoneQueryDigits(typed);
  if (digits === undefined || digits === '') return undefined;
  return digits === typed ? [typed] : [digits, typed];
}

/** The `@` before a handle dropped, so it matches saved with or without one. */
function withoutHandleSign(text: string): string {
  return text.replace(/^@+(?=[^@])/, '');
}

/** The words of `text` as terms. */
function wordTerms(text: string): SearchTerm[] {
  return searchWords(text).map((word) => [withoutHandleSign(word)]);
}

/** `q` as one phrase — when the whole of it is a typed number, its digits too. */
export function typedPhraseTerms(q: string): SearchTerm[] {
  return [numberTerm(q) ?? [withoutHandleSign(q)]];
}

/**
 * The words of `q`, each number that stands alone in it as one term (NS6) — `Meera +91 98250-11241`
 * → `Meera`, `9825011241`; the digits inside a handle or an email stay as typed.
 */
export function typedWordTerms(q: string): SearchTerm[] {
  const whole = numberTerm(q);
  if (whole) return [whole];
  const terms: SearchTerm[] = [];
  let end = 0;
  // Folding keeps every position, so a match in the folded text is the same slice of `q`.
  for (const { index, 0: run } of foldDigits(q).matchAll(NUMBER_RUN)) {
    terms.push(...wordTerms(q.slice(end, index)));
    end = index + run.length;
    const term = numberTerm(q.slice(index, end).trim());
    if (term) terms.push(term);
  }
  terms.push(...wordTerms(q.slice(end)));
  return terms.length === 0 ? [[q]] : terms;
}

/** `q` in the likeliest way it is stored — `Meera +91 98250-11241` → `Meera 9825011241`. */
export function typedSearchText(q: string): string {
  return typedWordTerms(q)
    .map(([likeliest]) => likeliest)
    .join(' ');
}
