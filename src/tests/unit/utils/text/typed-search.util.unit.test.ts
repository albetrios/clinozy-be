import { describe, expect, it } from 'vitest';
import {
  foldDigits,
  phoneQueryDigits,
  type SearchTerm,
  searchWords,
  typedPhraseTerms,
  typedSearchText,
  typedWordTerms,
} from '@/shared/utils/text/typed-search.util.js';

describe('typed-search.util', () => {
  it('foldDigits reads Arabic, Persian and Hindi digits as 0–9 and nothing else', () => {
    expect(foldDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789');
    expect(foldDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789');
    expect(foldDigits('०१२३४५६७८९')).toBe('0123456789');
    expect(foldDigits('Meera ९8٢ कक्ष @a.b')).toBe('Meera 982 कक्ष @a.b');
  });

  it('phoneQueryDigits reads a number typed any way as its ten digits', () => {
    for (const q of [
      '9825011241',
      '98250 11241',
      '098250 11241',
      '+91 98250-11241',
      '+ 91 98250 11241',
      '(+91) 98250.11241',
      '91 98250 11241',
      '+۹۱ ۹۸۲۵۰ ۱۱۲۴۱',
      '०९८२५० 11241',
    ]) {
      expect(phoneQueryDigits(q), q).toBe('9825011241');
    }
    expect(phoneQueryDigits('+91 98250')).toBe('98250');
    // The start of a number, its country code written any way: also `(+91)`, `( +91 )` and `+ 91`
    for (const typed of ['(+91) 9825', '( +91 ) 9825', '+ 91 9825', '+(91) 9825', '(+९१) ९८२५']) {
      expect(phoneQueryDigits(typed), typed).toBe('9825');
      expect(matches('Meera 9825011241', typedWordTerms(typed)), typed).toBe(true);
      expect(matches('Meera 9825011241', typedWordTerms(`meera ${typed}`)), typed).toBe(true);
    }
    for (const q of ['Meera', '@9825011241', '+-', 'a.12']) {
      expect(phoneQueryDigits(q), q).toBeUndefined();
    }
  });

  it('searchWords splits on any whitespace and drops empty words', () => {
    expect(searchWords('  Meera\t iyer  9825 ')).toEqual(['Meera', 'iyer', '9825']);
    expect(searchWords('   ')).toEqual([]);
  });

  it('typedSearchText reads a number standing alone as its digits (NS6)', () => {
    const read: Record<string, string> = {
      'Meera +91 98250-11241': 'Meera 9825011241',
      '98250 11241 meera iyer': '9825011241 meera iyer',
      'meera (98250) 11241  iyer': 'meera 9825011241 iyer',
      'Meera 98250': 'Meera 98250',
      'iyer meera': 'iyer meera',
      'meera 098250 11241': 'meera 9825011241',
      'Meera +91': 'Meera',
      '-98250 11241': '9825011241',
      'riya1990 98250 11241': 'riya1990 9825011241',
    };
    for (const [q, text] of Object.entries(read)) expect(typedSearchText(q), q).toBe(text);
  });

  it('typedWordTerms leaves the digits inside a word alone and drops the @ of a handle', () => {
    expect(typedWordTerms('@kavya.12.05')).toEqual([['kavya.12.05']]);
    expect(typedWordTerms('@12.05.kavya 98250 11241')).toEqual([
      ['12.05.kavya'],
      ['9825011241', '98250 11241'],
    ]);
    expect(typedWordTerms('meera.12.05@example.com')).toEqual([['meera.12.05@example.com']]);
    expect(typedWordTerms('dr_24.07 24.07_dr')).toEqual([['dr_24.07'], ['24.07_dr']]);
    expect(typedWordTerms('@')).toEqual([['@']]);
  });

  /** Whether a saved text matches every term — what the SQL condition does, in memory. */
  function matches(saved: string, terms: readonly SearchTerm[]): boolean {
    const text = saved.toLowerCase();
    return terms.every((term) =>
      term.some((reading) =>
        typeof reading === 'string'
          ? text.includes(reading.toLowerCase())
          : matches(saved, reading),
      ),
    );
  }

  it('loses no match: any part of a saved text still finds it, by phrase and by word', () => {
    const saved = 'Shree @Home +91 98250-11241 (24 7) No. 5 - 12 १२३ 98.5 2026-27/0412 @dr.24_07';
    for (let start = 0; start < saved.length; start += 1) {
      for (let end = start + 1; end <= saved.length; end += 1) {
        const q = saved.slice(start, end).trim();
        if (q === '') continue;
        expect(matches(saved, typedPhraseTerms(q)), q).toBe(true);
        expect(matches(saved, typedWordTerms(q)), q).toBe(true);
      }
    }
  });

  it('loses no match: a name in Hindi digits beside a number, in any order', () => {
    const saved = 'Ward १२३ RVW ४५ c-37 9881241231';
    for (const q of [
      'ward १२३ 9881241231',
      'ward १२३ 98812',
      '98812 १२३ ward',
      '१२३ 98812 41231',
      '98812 41231 १२३',
      '४५ १२३',
      '१२३ 098812 41231 ४५',
      '45 98812 41231',
      '१२३ - 98812',
    ]) {
      expect(matches(saved, typedWordTerms(q)), q).toBe(q !== '45 98812 41231');
    }
    // Half typed, ASCII digits with a space are one number: never people who hold the pieces apart.
    expect(matches('Ward 11 9712734111', typedWordTerms('97127 11'))).toBe(false);
    expect(matches('Ward 9712711234', typedWordTerms('97127 11'))).toBe(true);
    expect(matches('Ward 24 9881241231', typedWordTerms('24 +91 98812 41231'))).toBe(true);
    // A whole number stays one number, never its two halves in two others.
    expect(matches('9881299999 8888841231', typedWordTerms('98812 41231'))).toBe(false);
  });

  it('finds whatever the reading before it found (seeded random searches)', () => {
    /** The reading this one replaced: ASCII numbers joined wherever they stood, then every word. */
    const phoneBefore = (q: string): string | undefined => {
      if (!(/^[\d\s+().-]+$/.test(q) && /\d/.test(q))) return undefined;
      const digits = q.replace(/\D/g, '');
      if (q.startsWith('+91')) return digits.slice(2);
      return digits.length > 10 && /^(91|0)/.test(digits) ? digits.slice(-10) : digits;
    };
    const termsBefore = (q: string): SearchTerm[] =>
      searchWords(
        phoneBefore(q) ?? q.replace(/\+?\d[\d\s().-]*\d|\d/g, (run) => phoneBefore(run) ?? run),
      ).map((word): SearchTerm => [word]);

    let seed = 20261230;
    const below = (limit: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * limit);
    };
    const pick = (values: readonly string[]): string => values[below(values.length)] ?? '';
    const names = ['Ward', '१२३', '४५ ६७', '٤٥', 'Al\u2013Noor', '24 7', '12', '98.5', 'dr.24_07'];
    const mobiles = ['9881241231', '9825011241', '9112398812'];
    let found = 0;
    for (let round = 0; round < 40_000; round += 1) {
      const mobile = pick(mobiles);
      const parts = [
        pick(names),
        pick(names),
        pick(['@kavya.12.05', 'meera.12@example.com', '45']),
      ];
      const saved = [...parts, `c-${below(200)}`, mobile].join(' ').toLowerCase();
      const spaced = `${mobile.slice(0, 5)}${pick([' ', '-', '  '])}${mobile.slice(5)}`;
      const typed = pick([
        mobile,
        spaced,
        `+91 ${spaced}`,
        `0${spaced}`,
        mobile.slice(0, 5),
        '+91',
      ]);
      const words = [...parts.flatMap((part) => part.split(' ')), typed, pick(['-', '12', 'ward'])];
      const q = Array.from({ length: 1 + below(4) }, () => pick(words)).join(' ');
      // Fewer than four digits alone were, and are, refused before any reading (400 `q`).
      if ((phoneBefore(q)?.length ?? 4) < 4) continue;
      if (!matches(saved, termsBefore(q))) continue;
      found += 1;
      expect(matches(saved, typedWordTerms(q)), `${q} in ${saved}`).toBe(true);
    }
    expect(found).toBeGreaterThan(5000);
  });

  it('reads a number pasted with direction marks or a typographic dash', () => {
    for (const q of [
      '\u202a+91 98812 41231\u202c',
      '\u200e+91 98812 41231',
      '\u2066098812\u200f 41231\u2069',
      '98812\u201041231',
      '98812\u201141231',
      '98812\u201341231',
      '+91\u201498812\u221241231',
    ]) {
      expect(phoneQueryDigits(q), q).toBe('9881241231');
      expect(matches('Asha 9881241231', typedPhraseTerms(q)), q).toBe(true);
      expect(matches('Asha 9881241231', typedWordTerms(`asha ${q}`)), q).toBe(true);
    }
    expect(phoneQueryDigits('\u202a+91 98812\u202c')).toBe('98812');
    expect(matches('Asha 9881241231', typedWordTerms('\u202aAsha\u202c \u202c'))).toBe(true);
    for (const saved of ['Al\u2013Noor 5\u20137', '\u200eAsha\u200f 12']) {
      expect(matches(saved, typedWordTerms(saved)), saved).toBe(true);
      expect(matches(saved, typedPhraseTerms(saved)), saved).toBe(true);
    }
  });

  it('keeps a number as typed too, and a lone country code as it is', () => {
    expect(typedWordTerms('ward १२३')).toEqual([['ward'], ['123', '१२३']]);
    expect(typedPhraseTerms('24 7')).toEqual([['247', '24 7']]);
    expect(typedPhraseTerms('9825011241')).toEqual([['9825011241']]);
    expect(typedPhraseTerms('Agency 24 7')).toEqual([['Agency 24 7']]);
    expect(typedPhraseTerms('+91')).toEqual([['+91']]);
    expect(typedPhraseTerms('@kavya.12.05')).toEqual([['kavya.12.05']]);
    expect(typedWordTerms('+91')).toEqual([['+91']]);
  });
});
