import { describe, expect, it } from 'vitest';
import {
  foldDigits,
  phoneQueryDigits,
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

  it('loses no match: any part of a saved text still finds it, by phrase and by word', () => {
    const saved = 'Shree @Home +91 98250-11241 (24 7) No. 5 - 12 १२३ 98.5 2026-27/0412 @dr.24_07';
    for (let start = 0; start < saved.length; start += 1) {
      for (let end = start + 1; end <= saved.length; end += 1) {
        const q = saved.slice(start, end).trim();
        if (q === '') continue;
        for (const terms of [typedPhraseTerms(q), typedWordTerms(q)]) {
          const isFound = terms.every((term) => term.some((reading) => saved.includes(reading)));
          expect(isFound, q).toBe(true);
        }
      }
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
