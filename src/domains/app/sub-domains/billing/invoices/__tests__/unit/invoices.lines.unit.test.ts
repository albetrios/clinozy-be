import { describe, expect, it } from 'vitest';
import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';
import { sessionsOf } from '@/domains/app/sub-domains/billing/invoices/invoices.lines.js';

/** A session offering as the planner reads it — only its category and sessions matter here. */
const pack = { id: 1, category: 'package', sessions: 5 } as unknown as BaseRecordRow;

/** The sessions of a kept line of `quantity` units holding `stored`, saved with `next` units. */
function kept(line: {
  stored: number;
  perUnit: number | null;
  quantity: number;
  next: number;
}): number | null {
  return sessionsOf({
    offering: pack,
    kept: {
      quantity: line.quantity,
      sessions_total: line.stored,
      sessions_per_unit: line.perUnit,
    },
    keepsItem: true,
    quantity: line.next,
    extraSessions: 0,
  });
}

/**
 * The sessions a bill line sells (PK4, B12): a kept line keeps what is stored, so sessions staff took
 * off stay off; another quantity moves what the changed units were sold with
 * (fix-bill-save-and-contact-form BF17).
 */
describe('sessionsOf', () => {
  it('keeps the stored sessions while the quantity is the same', () => {
    expect(kept({ stored: 10, perUnit: 5, quantity: 2, next: 2 })).toBe(10);
    expect(kept({ stored: 9, perUnit: 5, quantity: 2, next: 2 })).toBe(9);
    expect(kept({ stored: 1, perUnit: 6, quantity: 3, next: 3 })).toBe(1);
  });

  it('adds or takes what the changed units were sold with, below one session for the save to refuse', () => {
    const pack = { perUnit: 6 };
    expect(kept({ ...pack, stored: 6, quantity: 1, next: 2 })).toBe(12);
    expect(kept({ ...pack, stored: 1, quantity: 1, next: 2 })).toBe(7);
    expect(kept({ ...pack, stored: 1, quantity: 2, next: 3 })).toBe(7);
    expect(kept({ ...pack, stored: 3, quantity: 1, next: 3 })).toBe(15);
    expect(kept({ ...pack, stored: 8, quantity: 2, next: 1 })).toBe(2);
    expect(kept({ ...pack, stored: 7, quantity: 2, next: 1 })).toBe(1);
    expect(kept({ ...pack, stored: 6, quantity: 2, next: 1 })).toBe(0);
    expect(kept({ ...pack, stored: 3, quantity: 2, next: 1 })).toBe(-3);
    expect(kept({ stored: 3, perUnit: 1, quantity: 1, next: 2 })).toBe(4);
  });

  it('shares what is stored when the sessions a unit was sold with are not known', () => {
    const old = { perUnit: null };
    expect(kept({ ...old, stored: 9, quantity: 2, next: 2 })).toBe(9);
    expect(kept({ ...old, stored: 5, quantity: 1, next: 2 })).toBe(10);
    expect(kept({ ...old, stored: 14, quantity: 2, next: 1 })).toBe(7);
    expect(kept({ ...old, stored: 1, quantity: 3, next: 1 })).toBe(1);
  });

  it('sells a new or changed line at the offering’s sessions plus the free ones', () => {
    const line = { offering: pack, keepsItem: false, quantity: 2, extraSessions: 1 };
    expect(sessionsOf({ ...line, kept: undefined })).toBe(12);
    expect(
      sessionsOf({ ...line, kept: { quantity: 2, sessions_total: 9, sessions_per_unit: 5 } }),
    ).toBe(12);
  });

  it('keeps what a kept line sold, whatever its offering is today', () => {
    for (const offering of [
      { ...pack, category: 'product' } as BaseRecordRow,
      { ...pack, category: 'consultation', sessions: 1 } as BaseRecordRow,
      null,
    ]) {
      const line = { offering, keepsItem: true, extraSessions: 0 };
      expect(
        sessionsOf({
          ...line,
          kept: { quantity: 1, sessions_total: 6, sessions_per_unit: 6 },
          quantity: 1,
        }),
      ).toBe(6);
      expect(
        sessionsOf({
          ...line,
          kept: { quantity: 2, sessions_total: 12, sessions_per_unit: 6 },
          quantity: 1,
        }),
      ).toBe(6);
    }
  });

  it('sells none on a kept line that sold none, also once its offering is a package', () => {
    const kept = { quantity: 1, sessions_total: null, sessions_per_unit: null };
    const line = { offering: pack, kept, keepsItem: true, extraSessions: 0 };
    expect(sessionsOf({ ...line, quantity: 1 })).toBeNull();
    expect(sessionsOf({ ...line, quantity: 2 })).toBeNull();
  });

  it('sells none for an offering without sessions', () => {
    const consultation = { ...pack, category: 'consultation' } as BaseRecordRow;
    expect(
      sessionsOf({
        offering: consultation,
        kept: undefined,
        keepsItem: false,
        quantity: 1,
        extraSessions: 0,
      }),
    ).toBeNull();
  });
});
