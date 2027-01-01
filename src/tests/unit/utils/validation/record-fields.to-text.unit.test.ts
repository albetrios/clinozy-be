import { describe, expect, it } from 'vitest';
import { toInstant, toText } from '@/shared/utils/validation/record-fields.util.js';
import { toCsv } from '@/shared/utils/text/csv.util.js';

describe('toText', () => {
  it('is empty for null and undefined', () => {
    expect(toText(null)).toBe('');
    expect(toText(undefined)).toBe('');
  });

  it('passes text through and prints numbers, booleans and bigints', () => {
    expect(toText('Vesu')).toBe('Vesu');
    expect(toText(12.5)).toBe('12.5');
    expect(toText(false)).toBe('false');
    expect(toText(9007199254740993n)).toBe('9007199254740993');
  });

  it('writes a Date as ISO 8601 and anything else as JSON', () => {
    expect(toText(new Date('2026-10-09T05:30:00.000Z'))).toBe('2026-10-09T05:30:00.000Z');
    expect(toText({ a: 1 })).toBe('{"a":1}');
    expect(toText(['x', 2])).toBe('["x",2]');
  });
});

describe('toInstant', () => {
  it('keeps null and writes a Date or text as an instant', () => {
    expect(toInstant(null)).toBeNull();
    expect(toInstant(new Date('2026-10-09T00:00:00.000Z'))).toBe('2026-10-09T00:00:00.000Z');
    expect(toInstant('2026-10-09T00:00:00Z')).toBe('2026-10-09T00:00:00Z');
  });
});

describe('toCsv cells', () => {
  const cells = (row: Record<string, unknown>) => toCsv([row]).split('\r\n')[1];

  it('joins lists with | (objects as JSON, quoted as any item that holds a quote) and defuses formulas', () => {
    expect(cells({ tags: ['a', { b: 1 }], note: '=SUM(A1)', empty: null })).toBe(
      '"a|""{""""b"""":1}""",\'=SUM(A1),',
    );
  });

  it('writes a list of records as one JSON array', () => {
    expect(
      cells({
        prices: [
          { branch_id: null, price: 10 },
          { branch_id: 'brn_a', price: 9 },
        ],
      }),
    ).toBe('"[{""branch_id"":null,""price"":10},{""branch_id"":""brn_a"",""price"":9}]"');
    expect(cells({ prices: [] })).toBe('');
  });

  it('keeps a list item that holds | or a quote whole: in quotes, its own doubled', () => {
    // The cell a spreadsheet shows: one more|"red|blue"|green.
    expect(cells({ tags: ['one more', 'red|blue', 'green'] })).toBe(
      '"one more|""red|blue""|green"',
    );
    expect(cells({ tags: ['vip', 'morning'] })).toBe('vip|morning');
    expect(cells({ tags: ['=1+1', 'vip'] })).toBe("'=1+1|vip");
  });

  it('writes a phone number as is but still defuses a formula that starts with +', () => {
    expect(
      cells({ phone: '+919812345678', plain: '9812345678', sum: '+1+cmd', short: '+123' }),
    ).toBe("+919812345678,9812345678,'+1+cmd,'+123");
  });

  it('writes a plain negative amount as is but still defuses a formula that starts with -', () => {
    expect(cells({ balance: -12.5, offset: '-3', sum: '-1+cmd', reference: '-A1' })).toBe(
      "-12.5,-3,'-1+cmd,'-A1",
    );
  });
});
