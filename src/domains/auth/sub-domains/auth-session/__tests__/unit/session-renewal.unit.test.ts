import { describe, expect, it } from 'vitest';
import { generateRefreshSecret, isIssuedRefreshSecret } from '@/domains/auth/auth.http.util.js';
import {
  hashRefreshSecret,
  resolveSessionRenewal,
  type SessionRenewalState,
} from '@/domains/auth/sub-domains/auth-session/session-renewal.js';
import { REFRESH_TOKEN_REUSE_GRACE_MS } from '@/shared/constants/security.constants.js';

const userPublicId = 'usr_renewal';
const start = Date.parse('2026-12-29T10:00:00.000Z');
const second = 1000;
const minute = 60 * second;

/** A session's row, as the repository leaves it after each renewal. */
class SessionRow {
  state: SessionRenewalState;

  constructor(secret: string) {
    this.state = {
      refresh_token_hash: hashRefreshSecret(secret),
      previous_refresh_token_hash: null,
      refresh_token_rotated_at: null,
    };
  }

  renew(refreshSecret: string, now: number) {
    const renewal = resolveSessionRenewal({ state: this.state, userPublicId, refreshSecret, now });
    if (renewal.kind === 'refused') return { kind: renewal.kind, answer: '' };
    this.state = {
      ...this.state,
      refresh_token_hash: hashRefreshSecret(renewal.refreshSecret),
      ...(renewal.kind === 'rotate' && {
        previous_refresh_token_hash: hashRefreshSecret(refreshSecret),
        refresh_token_rotated_at: new Date(now),
      }),
    };
    return { kind: renewal.kind, answer: renewal.refreshSecret };
  }
}

function newSession() {
  const first = generateRefreshSecret({ userPublicId });
  return { first, row: new SessionRow(first) };
}

describe('resolveSessionRenewal (bug 39)', () => {
  it.each([0, 1, 2, 3, 4])(
    'accepts five renewals with one secret, and answer %i of them renews later',
    (kept) => {
      const { first, row } = newSession();
      const answers = [0, 2, 4, 20, 59].map((seconds) =>
        row.renew(first, start + seconds * second),
      );
      expect(answers.map((step) => step.kind)).toEqual([
        'rotate',
        'repeat',
        'repeat',
        'repeat',
        'repeat',
      ]);
      expect(new Set(answers.map((step) => step.answer)).size).toBe(5);
      // Whichever answer the browser kept, long after the window.
      expect(row.renew(answers[kept]!.answer, start + 15 * minute).kind).toBe('rotate');
    },
  );

  it('refuses the same secret once the window is over, and a repeat never extends it', () => {
    const { first, row } = newSession();
    row.renew(first, start);
    expect(row.renew(first, start + REFRESH_TOKEN_REUSE_GRACE_MS - 1).kind).toBe('repeat');
    expect(row.renew(first, start + REFRESH_TOKEN_REUSE_GRACE_MS).kind).toBe('refused');
  });

  it('refuses the other answers, and the secret before them, once one is used', () => {
    const { first, row } = newSession();
    const one = row.renew(first, start).answer;
    const two = row.renew(first, start + second).answer;
    expect(row.renew(one, start + 2 * second).kind).toBe('rotate');
    expect(row.renew(two, start + 3 * second).kind).toBe('refused');
    expect(row.renew(first, start + 3 * second).kind).toBe('refused');
    // The one just used may still be repeated: its own answer can be lost too.
    expect(row.renew(one, start + 3 * second).kind).toBe('repeat');
  });

  // Each holder's renewal ends the other's access token, so an active one renews within seconds.
  it.each([5, 15, 45])(
    'never lets two holders of one session renew side by side (%i s apart)',
    (gap) => {
      const { first, row } = newSession();
      const holders = [first, first];
      const kinds: string[] = [];
      for (let turn = 0; turn < 4; turn += 1) {
        const step = row.renew(holders[turn % 2]!, start + turn * gap * second);
        kinds.push(step.kind);
        holders[turn % 2] = step.answer;
      }
      expect(kinds).toEqual(['rotate', 'repeat', 'rotate', 'refused']);
    },
  );

  it('refuses a secret the session never held', () => {
    const { first, row } = newSession();
    const other = generateRefreshSecret({ userPublicId });
    expect(row.renew(other, start).kind).toBe('refused');
    row.renew(first, start);
    expect(row.renew(other, start + second).kind).toBe('refused');
    row.state = { ...row.state, refresh_token_hash: null };
    expect(row.renew(first, start + second).kind).toBe('refused');
  });

  it('refuses the answer of another session', () => {
    const mine = newSession();
    const other = newSession();
    mine.row.renew(mine.first, start);
    const answer = other.row.renew(other.first, start).answer;
    expect(mine.row.renew(answer, start + second).kind).toBe('refused');
  });

  // During a deploy the release before this one may have answered first, with a secret that names
  // no predecessor; and that release must recognize this one's answers as issued.
  it('works beside the release before it', () => {
    const { first, row } = newSession();
    row.state = {
      refresh_token_hash: hashRefreshSecret(generateRefreshSecret({ userPublicId })),
      previous_refresh_token_hash: hashRefreshSecret(first),
      refresh_token_rotated_at: new Date(start),
    };
    const answers = [1, 2, 3].map((seconds) => row.renew(first, start + seconds * second).answer);
    expect(row.renew(answers[0]!, start + 15 * minute).kind).toBe('rotate');
    for (const refreshSecret of answers) {
      expect(isIssuedRefreshSecret({ userPublicId, refreshSecret })).toBe(true);
    }
  });
});
