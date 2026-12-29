import { describe, expect, it } from 'vitest';
import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';
import { sessionsOf } from '@/domains/app/sub-domains/billing/invoices/invoices.lines.js';

/** A session offering as the planner reads it — only its category and sessions matter here. */
const pack = { id: 1, category: 'package', sessions: 5 } as unknown as BaseRecordRow;

/** The sessions of a kept line of `quantity` units holding `stored`, saved with `next` units. */
function kept(stored: number, quantity: number, next: number): number | null {
  return sessionsOf({
    offering: pack,
    kept: { quantity, sessions_total: stored },
    keepsItem: true,
    quantity: next,
    extraSessions: 0,
  });
}

/**
 * The sessions a bill line sells (PK4, B12; fix-lane-one-edge-cases LO8): a kept line keeps what is
 * stored, so sessions staff took off stay off; another quantity moves only the changed units.
 */
describe('sessionsOf', () => {
  it('keeps the stored sessions while the quantity is the same', () => {
    expect(kept(10, 2, 2)).toBe(10);
    expect(kept(9, 2, 2)).toBe(9);
    expect(kept(1, 3, 3)).toBe(1);
  });

  it('adds or takes the changed units, at least one session left', () => {
    expect(kept(10, 2, 3)).toBe(15);
    expect(kept(9, 2, 3)).toBe(14);
    expect(kept(9, 2, 1)).toBe(4);
    expect(kept(1, 3, 1)).toBe(1);
  });

  it('sells a new or changed line at the offering’s sessions plus the free ones', () => {
    const line = { offering: pack, keepsItem: false, quantity: 2, extraSessions: 1 };
    expect(sessionsOf({ ...line, kept: undefined })).toBe(12);
    expect(sessionsOf({ ...line, kept: { quantity: 2, sessions_total: 9 } })).toBe(12);
  });

  it('keeps what a kept line sold, whatever its offering is today', () => {
    for (const offering of [
      { ...pack, category: 'product' } as BaseRecordRow,
      { ...pack, category: 'consultation', sessions: 1 } as BaseRecordRow,
      null,
    ]) {
      const line = { offering, keepsItem: true, extraSessions: 0 };
      expect(sessionsOf({ ...line, kept: { quantity: 1, sessions_total: 6 }, quantity: 1 })).toBe(
        6,
      );
      expect(sessionsOf({ ...line, kept: { quantity: 2, sessions_total: 12 }, quantity: 1 })).toBe(
        6,
      );
    }
  });

  it('sells none on a kept line that sold none, also once its offering is a package', () => {
    const kept = { quantity: 1, sessions_total: null };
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
