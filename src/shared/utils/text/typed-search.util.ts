/**
 * How a typed search reads — the one place that decides what is a phone number in a `q`, used by
 * every list that searches people, suppliers and medical reps by their number.
 */

/** The digit scripts read as 0–9: Arabic-Indic, extended Arabic-Indic (Persian, Urdu), Devanagari. */
const TYPED_DIGIT = /[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F]/g;
/** The zero of each script in {@link TYPED_DIGIT}, highest first; its digits follow it in order. */
const DIGIT_ZEROS = [0x0966, 0x06f0, 0x0660] as const;

/** The hyphens, dashes and minus sign a page or a document puts in a number, each read as `-`. */
const TYPOGRAPHIC_DASH = /[\u2010-\u2015\u2212]/g;
/** The invisible direction marks that come along when a number is copied from a chat or a page. */
const DIRECTION_MARK = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g;

/** A typed number: digits with the separators people type (`+91 98765-43210`). */
const PHONE_QUERY = /^[\d\s+().-]+$/;
/** The digits of a full Indian number after its `91` country code or `0` trunk prefix. */
const LOCAL_NUMBER_LENGTH = 10;

/**
 * A typed number standing alone in a text: from the start of a word to the end of a word, only
 * digits, the separators people type and direction marks. Digits joined to anything else
 * (`kavya.12.05`, `meera.12.05@example.com`, `dr_24`) are part of that word, not a number.
 */
const NUMBER_RUN =
  /(?<!\S)(?:[(+]\s+)*[+().\u200E\u200F\u202A-\u202E\u2066-\u2069-]*\d[\d\s().\u200E\u200F\u202A-\u202E\u2066-\u2069-]*(?!\S)/g;

/** One part of a search: the ways it may be stored, any of which matches — the likeliest first. */
export type SearchTerm = readonly [string, ...SearchReading[]];

/** One way a {@link SearchTerm} may be stored: a text, or several terms that must all match. */
export type SearchReading = string | readonly SearchTerm[];

/** Arabic-Indic, extended Arabic-Indic and Devanagari digits as 0–9; every other character as is. */
export function foldDigits(text: string): string {
  return text.replace(TYPED_DIGIT, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code - (DIGIT_ZEROS.find((zero) => code >= zero) ?? code));
  });
}

/** Digits as 0–9 and typographic dashes as `-`, every character staying at its position. */
function foldInPlace(text: string): string {
  return foldDigits(text).replace(TYPOGRAPHIC_DASH, '-');
}

/**
 * A `q` as a number pattern reads it (`#2371`, `PT-0412`, a phone): digits of any script as 0–9,
 * typographic dashes as `-`, direction marks and outer spaces left out. For reading a number only —
 * a text match uses `q` as typed.
 */
export function foldTypedNumber(q: string): string {
  return foldInPlace(q).replace(DIRECTION_MARK, '').trim();
}

/**
 * The digits of a typed number (CT9) — `+91 98765-43210` → `9876543210`, in any script and with any
 * dash {@link foldTypedNumber} reads: a typed country code (`+91`, `(+91)`, `+ 91`, even on part of a number) or a
 * full number's `91` / `0` dropped; undefined when `q` is not a typed number.
 */
export function phoneQueryDigits(q: string): string | undefined {
  const folded = foldTypedNumber(q);
  if (!(PHONE_QUERY.test(folded) && /\d/.test(folded))) return undefined;
  const digits = folded.replace(/\D/g, '');
  if (/^[\s(]*\+[\s(]*91/.test(folded)) return digits.slice(2);
  if (digits.length > LOCAL_NUMBER_LENGTH && (digits.startsWith('91') || digits.startsWith('0'))) {
    return digits.slice(digits.length - LOCAL_NUMBER_LENGTH);
  }
  return digits;
}

/** The words of a search, split on whitespace, empty ones dropped. */
export function searchWords(q: string): string[] {
  return q.split(/\s+/).filter((word) => word !== '');
}

/** A term of the readings given, a repeated or empty one left out; undefined when none is left. */
function termOf(readings: readonly SearchReading[]): SearchTerm | undefined {
  const [first, ...others] = [...new Set(readings)].filter((reading) => reading.length > 0);
  return typeof first === 'string' ? [first, ...others] : undefined;
}

/**
 * A typed number as its digits, or as typed — a name or a handle may hold it that way (`24 7`,
 * `12.05`, `१२३`). Undefined for a lone country code (`+91`): no digits to look for yet.
 */
function numberTerm(typed: string): SearchTerm | undefined {
  const digits = phoneQueryDigits(typed);
  if (digits === undefined || digits === '') return undefined;
  return termOf([digits, typed.replace(DIRECTION_MARK, '').trim(), typed]);
}

/** A text as typed, a handle's `@` and copied direction marks optional; undefined when only marks. */
function textTerm(typed: string): SearchTerm | undefined {
  const visible = typed.replace(DIRECTION_MARK, '');
  if (visible === '') return undefined;
  const readings = [visible.replace(/^@+(?=[^@])/, '')];
  return termOf(visible === typed ? readings : [...readings, typed]);
}

/** The terms that say something. */
function present(terms: readonly (SearchTerm | undefined)[]): SearchTerm[] {
  return terms.filter((term) => term !== undefined);
}

/**
 * `words` with the ASCII ones that stand together joined again — `१२३ 98250 11241` → two parts; a
 * `+` starts a new number.
 */
function partsByScript(words: readonly string[]): string[] {
  const parts: { text: string; isAscii: boolean }[] = [];
  for (const word of words) {
    const isAscii = word === foldDigits(word);
    const last = parts.at(-1);
    if (last?.isAscii && isAscii && !word.startsWith('+')) last.text += ` ${word}`;
    else parts.push({ text: word, isAscii });
  }
  return parts.map((part) => part.text);
}

/**
 * A run of numbers in a word search. Spaces do not say whether it is one number (`98250 11241`) or
 * several, so where the typing itself tells them apart — other digits beside ASCII ones (`१२३ 98250`,
 * a name's and a mobile's), a `+` further on — it reads as its parts too, all of which must match.
 * ASCII digits with spaces alone stay one number: a half-typed mobile (`97127 11`) must not find
 * people who hold the two pieces in different places.
 */
function numberRunTerm(run: string): SearchTerm | undefined {
  const term = numberTerm(run);
  const words = searchWords(run);
  const hasOtherDigits = run !== foldDigits(run);
  const isSeveral = hasOtherDigits || words.slice(1).some((word) => word.startsWith('+'));
  if (!term || words.length < 2 || !isSeveral) return term;
  const isWholeMobile = phoneQueryDigits(run)?.length === LOCAL_NUMBER_LENGTH;
  return termOf([
    ...term,
    ...(hasOtherDigits && !isWholeMobile ? [present(words.map(numberTerm))] : []),
    present(
      partsByScript(words).map((part) =>
        part === foldDigits(part) || !isWholeMobile ? numberTerm(part) : [part],
      ),
    ),
  ]);
}

/** `q` as one phrase — when the whole of it is a typed number, its digits too. */
export function typedPhraseTerms(q: string): SearchTerm[] {
  return [numberTerm(q) ?? textTerm(q) ?? [q]];
}

/**
 * The words of `q`, each number that stands alone in it as one term (NS6) — `Meera +91 98250-11241`
 * → `Meera`, `9825011241`; the digits inside a handle or an email stay as typed.
 */
export function typedWordTerms(q: string): SearchTerm[] {
  const whole = numberRunTerm(q);
  if (whole) return [whole];
  const terms: SearchTerm[] = [];
  let end = 0;
  // Folding in place keeps every position, so a match in the folded text is the same slice of `q`.
  for (const { index, 0: run } of foldInPlace(q).matchAll(NUMBER_RUN)) {
    terms.push(...present(searchWords(q.slice(end, index)).map(textTerm)));
    end = index + run.length;
    terms.push(...present([numberRunTerm(q.slice(index, end).trim())]));
  }
  terms.push(...present(searchWords(q.slice(end)).map(textTerm)));
  return terms.length === 0 ? [[q]] : terms;
}

/** `q` in the likeliest way it is stored — `Meera +91 98250-11241` → `Meera 9825011241`. */
export function typedSearchText(q: string): string {
  return typedWordTerms(q)
    .map(([likeliest]) => likeliest)
    .join(' ');
}
