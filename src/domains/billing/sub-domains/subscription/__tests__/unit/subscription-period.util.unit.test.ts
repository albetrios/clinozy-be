import { describe, expect, it } from 'vitest';
import { addMonths } from '@/domains/billing/sub-domains/subscription/subscription-period.util.js';

/** UTC Date (month is 0-indexed) — the util works in UTC, so the test must not depend on the host's time zone. */
function utcDate(year: number, monthIndex: number, day: number): Date {
  return new Date(Date.UTC(year, monthIndex, day));
}

/** The UTC year, 0-indexed month and day of `date`. */
function utcParts(date: Date): [number, number, number] {
  return [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
}

describe('addMonths', () => {
  it('clamps Jan 31 + 1 month to Feb 28 in a non-leap year (no month-end overflow)', () => {
    const result = addMonths({ base: utcDate(2027, 0, 31), months: 1 });
    expect(utcParts(result)).toEqual([2027, 1, 28]);
  });

  it('clamps Jan 31 + 1 month to Feb 29 in a leap year', () => {
    const result = addMonths({ base: utcDate(2028, 0, 31), months: 1 });
    expect(utcParts(result)).toEqual([2028, 1, 29]);
  });

  it('clamps Mar 31 + 1 month to Apr 30 (30-day target month)', () => {
    const result = addMonths({ base: utcDate(2027, 2, 31), months: 1 });
    expect(utcParts(result)).toEqual([2027, 3, 30]);
  });

  it('preserves the day when the target month has enough days', () => {
    const result = addMonths({ base: utcDate(2027, 0, 15), months: 1 });
    expect(utcParts(result)).toEqual([2027, 1, 15]);
  });

  it('rolls the year over for a December start', () => {
    const result = addMonths({ base: utcDate(2027, 11, 31), months: 1 });
    expect(utcParts(result)).toEqual([2028, 0, 31]);
  });

  it('clamps Feb 29 + 12 months to Feb 28 of the following (non-leap) year', () => {
    const result = addMonths({ base: utcDate(2028, 1, 29), months: 12 });
    expect(utcParts(result)).toEqual([2029, 1, 28]);
  });

  it('does not mutate the input date', () => {
    const base = utcDate(2027, 0, 31);
    addMonths({ base, months: 1 });
    expect(utcParts(base)).toEqual([2027, 0, 31]);
  });

  it('counts the day in UTC, whatever the host zone: a late evening UTC keeps its UTC day', () => {
    // 20:00 UTC on 30 Jan is already 31 Jan in Asia/Kolkata.
    const result = addMonths({ base: new Date('2027-01-30T20:00:00.000Z'), months: 2 });
    expect(result.toISOString()).toBe('2027-03-30T20:00:00.000Z');
  });
});
