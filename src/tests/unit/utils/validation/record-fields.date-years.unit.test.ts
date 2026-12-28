import { describe, expect, it } from 'vitest';
import { ListAuditLogsQueryDto } from '@/domains/audit/audit.dto.js';
import {
  calendarDateSchema,
  instantSchema,
  yearMonthSchema,
} from '@/shared/utils/validation/record-fields.util.js';

/** The message of a refused value, or `ok`. */
function verdict(result: ReturnType<typeof calendarDateSchema.safeParse>): string {
  return result.success ? 'ok' : result.error.issues.map((issue) => issue.message).join(',');
}

const TOO_FAR = 'errors:validation.dateYearOutOfRange';

/**
 * The years a date takes (fix-lane-one-edge-cases LO12): 1900 to 2199 on every date and instant,
 * 1900 on for a month — a year the database refuses, or a mistyped one, is the caller's 400 and never a 500.
 */
describe('the years a date takes', () => {
  it.each([
    ['a date', calendarDateSchema, ''],
    ['an instant', instantSchema, 'T10:00:00Z'],
  ])('takes %s from 1900 to 2199', (_label, schema, time) => {
    expect(verdict(schema.safeParse(`1900-01-01${time}`))).toBe('ok');
    expect(verdict(schema.safeParse(`2199-12-31${time}`))).toBe('ok');
    for (const day of ['0000-05-10', '0026-12-28', '1899-12-31', '2200-01-01', '9999-12-31']) {
      expect(verdict(schema.safeParse(`${day}${time}`)), day).toBe(TOO_FAR);
    }
  });

  it('holds outside the app domain too — the audit log filter', () => {
    expect(ListAuditLogsQueryDto.safeParse({ from: '2026-01-01T00:00:00Z' }).success).toBe(true);
    expect(ListAuditLogsQueryDto.safeParse({ from: '0000-01-01T00:00:00Z' }).success).toBe(false);
  });

  it('says only that a malformed date is malformed', () => {
    for (const text of ['', 'abc', '12/05/2026']) {
      expect(verdict(calendarDateSchema.safeParse(text)), text).not.toContain(TOO_FAR);
      expect(verdict(instantSchema.safeParse(text)), text).not.toContain(TOO_FAR);
      expect(verdict(yearMonthSchema.safeParse(text)), text).not.toContain(TOO_FAR);
    }
  });

  it('takes a month from 1900 on, with no last year', () => {
    expect(verdict(yearMonthSchema.safeParse('2028-06'))).toBe('ok');
    expect(verdict(yearMonthSchema.safeParse('0000-06'))).toBe(TOO_FAR);
    expect(verdict(yearMonthSchema.safeParse('2026-13'))).toBe('errors:validation.yearMonthFormat');
    expect(verdict(yearMonthSchema.safeParse('9999-06'))).toBe('ok');
  });
});
