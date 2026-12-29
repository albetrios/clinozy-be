import { describe, expect, it } from 'vitest';
import { deriveNextRefreshSecret, generateRefreshSecret } from '@/domains/auth/auth.http.util.js';
import {
  hashRefreshSecret,
  resolveSessionRenewal,
  type SessionRenewalState,
} from '@/domains/auth/sub-domains/auth-session/session-renewal.js';
import {
  MAX_RETIRED_REFRESH_TOKENS,
  REFRESH_TOKEN_REUSE_GRACE_MS,
} from '@/shared/constants/security.constants.js';

const userPublicId = 'usr_renewal';
const start = Date.parse('2026-12-29T10:00:00.000Z');

function freshState(secret: string): SessionRenewalState {
  return {
    refresh_token_hash: hashRefreshSecret(secret),
    retired_refresh_tokens: [],
    previous_refresh_token_hash: null,
    refresh_token_rotated_at: null,
  };
}

/** A browser's renewal: the decision for `refreshSecret`, and the row as the service writes it. */
function renew(state: SessionRenewalState, refreshSecret: string, now: number) {
  const renewal = resolveSessionRenewal({ state, userPublicId, refreshSecret, now });
  const next: SessionRenewalState =
    renewal.kind === 'rotate'
      ? {
          refresh_token_hash: hashRefreshSecret(renewal.refreshSecret),
          retired_refresh_tokens: renewal.retiredRefreshTokens,
          previous_refresh_token_hash: state.refresh_token_hash,
          refresh_token_rotated_at: new Date(now),
        }
      : state;
  return { renewal, next };
}

function secretOf(renewal: ReturnType<typeof renew>['renewal']): string {
  if (renewal.kind === 'refused') throw new Error('refused');
  return renewal.refreshSecret;
}

describe('resolveSessionRenewal (bug 39)', () => {
  it('answers every repeat of one secret with the same current secret', () => {
    const first = generateRefreshSecret({ userPublicId });
    let state = freshState(first);
    const answers = [0, 2, 4, 20, 59].map((seconds) => {
      const step = renew(state, first, start + seconds * 1000);
      state = step.next;
      return step.renewal;
    });
    expect(answers.map((answer) => answer.kind)).toEqual([
      'rotate',
      'repeat',
      'repeat',
      'repeat',
      'repeat',
    ]);
    expect(new Set(answers.map(secretOf)).size).toBe(1);
    // Whichever answer the browser kept, its cookie renews long after the window.
    expect(renew(state, secretOf(answers[0]!), start + 15 * 60_000).renewal.kind).toBe('rotate');
  });

  it('answers a secret several steps old with the current one, inside its window', () => {
    const first = generateRefreshSecret({ userPublicId });
    const one = renew(freshState(first), first, start);
    const two = renew(one.next, secretOf(one.renewal), start + 1000);
    const three = renew(two.next, secretOf(two.renewal), start + 2000);
    const straggler = renew(three.next, first, start + 3000).renewal;
    expect(straggler).toEqual({ kind: 'repeat', refreshSecret: secretOf(three.renewal) });
  });

  it('refuses a secret once its own window is over, however recent the last renewal', () => {
    const first = generateRefreshSecret({ userPublicId });
    const one = renew(freshState(first), first, start);
    const repeat = renew(one.next, first, start + REFRESH_TOKEN_REUSE_GRACE_MS - 1);
    expect(repeat.renewal.kind).toBe('repeat');
    // The repeat did not extend it.
    expect(renew(repeat.next, first, start + REFRESH_TOKEN_REUSE_GRACE_MS).renewal.kind).toBe(
      'refused',
    );
    const two = renew(one.next, secretOf(one.renewal), start + REFRESH_TOKEN_REUSE_GRACE_MS + 1);
    expect(renew(two.next, first, start + REFRESH_TOKEN_REUSE_GRACE_MS + 2).renewal.kind).toBe(
      'refused',
    );
  });

  it('refuses a secret the session never held', () => {
    const state = freshState(generateRefreshSecret({ userPublicId }));
    const other = generateRefreshSecret({ userPublicId });
    expect(renew(state, other, start).renewal.kind).toBe('refused');
    expect(renew({ ...state, refresh_token_hash: null }, other, start).renewal.kind).toBe(
      'refused',
    );
  });

  it('accepts a repeat of a renewal the release before the list answered', () => {
    const first = generateRefreshSecret({ userPublicId });
    const state: SessionRenewalState = {
      refresh_token_hash: hashRefreshSecret(generateRefreshSecret({ userPublicId })),
      retired_refresh_tokens: [],
      previous_refresh_token_hash: hashRefreshSecret(first),
      refresh_token_rotated_at: new Date(start),
    };
    // Its successor was random, so the session moves on to a new secret, and keeps the old current.
    const { renewal, next } = renew(state, first, start + 1000);
    expect(renewal.kind).toBe('rotate');
    expect(next.retired_refresh_tokens.map((entry) => entry.hash)).toEqual([
      hashRefreshSecret(first),
      state.refresh_token_hash,
    ]);
  });

  it('keeps a bounded list', () => {
    const first = generateRefreshSecret({ userPublicId });
    let state = freshState(first);
    let secret = first;
    for (let step = 0; step < MAX_RETIRED_REFRESH_TOKENS + 5; step += 1) {
      const result = renew(state, secret, start + step);
      state = result.next;
      secret = secretOf(result.renewal);
    }
    expect(state.retired_refresh_tokens).toHaveLength(MAX_RETIRED_REFRESH_TOKENS);
  });

  it('derives a successor that depends on the user and on the secret', () => {
    const secret = generateRefreshSecret({ userPublicId });
    const next = deriveNextRefreshSecret({ userPublicId, refreshSecret: secret });
    expect(next).toBe(deriveNextRefreshSecret({ userPublicId, refreshSecret: secret }));
    expect(next).not.toBe(secret);
    expect(next).not.toBe(
      deriveNextRefreshSecret({ userPublicId: 'usr_other', refreshSecret: secret }),
    );
  });
});
