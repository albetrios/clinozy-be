import { describe, expect, it } from 'vitest';
import { deriveNextRefreshSecret, generateRefreshSecret } from '@/domains/auth/auth.http.util.js';
import {
  hashRefreshSecret,
  isJustRetiredSecret,
  resolveSessionRenewal,
  type SessionRenewalState,
} from '@/domains/auth/sub-domains/auth-session/session-renewal.js';
import { REFRESH_TOKEN_REUSE_GRACE_MS } from '@/shared/constants/security.constants.js';

const userPublicId = 'usr_renewal';
const start = Date.parse('2026-12-29T10:00:00.000Z');
const second = 1000;

function freshState(secret: string): SessionRenewalState {
  return {
    refresh_token_hash: hashRefreshSecret(secret),
    previous_refresh_token_hash: null,
    refresh_token_rotated_at: null,
  };
}

/** A browser's renewal: the decision for `refreshSecret`, and the row as the repository leaves it. */
function renew(state: SessionRenewalState, refreshSecret: string, now: number) {
  const renewal = resolveSessionRenewal({ state, userPublicId, refreshSecret, now });
  if (renewal.kind === 'refused') return { renewal, next: state, answer: null };
  const refresh_token_hash = hashRefreshSecret(renewal.refreshSecret);
  const next: SessionRenewalState =
    renewal.kind === 'rotate'
      ? {
          refresh_token_hash,
          previous_refresh_token_hash: state.refresh_token_hash,
          refresh_token_rotated_at: new Date(now),
        }
      : { ...state, refresh_token_hash };
  return { renewal, next, answer: renewal.refreshSecret };
}

describe('resolveSessionRenewal (bug 39)', () => {
  it('answers every repeat of one secret with the same current secret', () => {
    const first = generateRefreshSecret({ userPublicId });
    let state = freshState(first);
    const answers = [0, 2, 4, 20, 59].map((seconds) => {
      const step = renew(state, first, start + seconds * second);
      state = step.next;
      return step;
    });
    expect(answers.map((step) => step.renewal.kind)).toEqual([
      'rotate',
      'repeat',
      'repeat',
      'repeat',
      'repeat',
    ]);
    expect(new Set(answers.map((step) => step.answer)).size).toBe(1);
    // Whichever answer the browser kept, its cookie renews long after the window.
    expect(renew(state, answers[0]!.answer!, start + 15 * 60 * second).renewal.kind).toBe('rotate');
  });

  it('stays on the current secret for the whole window, so a late answer is never a retired one', () => {
    const first = generateRefreshSecret({ userPublicId });
    const one = renew(freshState(first), first, start);
    // Another tab already uses the new secret while the first answer is still on its way.
    const two = renew(one.next, one.answer!, start + 5 * second);
    expect(two).toMatchObject({ renewal: { kind: 'repeat' }, answer: one.answer });
    expect(two.next).toEqual(one.next);
    expect(renew(two.next, first, start + 6 * second).answer).toBe(one.answer);
  });

  it('refuses a retired secret once the window is over, and a repeat never extends it', () => {
    const first = generateRefreshSecret({ userPublicId });
    const one = renew(freshState(first), first, start);
    const late = start + REFRESH_TOKEN_REUSE_GRACE_MS;
    const repeat = renew(one.next, first, late - 1);
    expect(repeat.renewal.kind).toBe('repeat');
    expect(renew(repeat.next, first, late).renewal.kind).toBe('refused');
    const two = renew(one.next, one.answer!, late);
    expect(two.renewal.kind).toBe('rotate');
    expect(renew(two.next, first, late + 1).renewal.kind).toBe('refused');
    // The one just retired has a window of its own.
    expect(renew(two.next, one.answer!, late + 1).answer).toBe(two.answer);
  });

  it('refuses a secret the session never held', () => {
    const state = freshState(generateRefreshSecret({ userPublicId }));
    const other = generateRefreshSecret({ userPublicId });
    expect(renew(state, other, start).renewal.kind).toBe('refused');
    expect(renew({ ...state, refresh_token_hash: null }, other, start).renewal.kind).toBe(
      'refused',
    );
  });

  // During a deploy the release before this one may have answered first, with a random successor.
  it('settles repeats of a renewal another release answered on one secret', () => {
    const first = generateRefreshSecret({ userPublicId });
    let state: SessionRenewalState = {
      refresh_token_hash: hashRefreshSecret(generateRefreshSecret({ userPublicId })),
      previous_refresh_token_hash: hashRefreshSecret(first),
      refresh_token_rotated_at: new Date(start),
    };
    const answers = [1, 2, 3, 4, 5].map((seconds) => {
      const step = renew(state, first, start + seconds * second);
      state = step.next;
      return step;
    });
    expect(answers.map((step) => step.renewal.kind)).toEqual([
      'replace',
      'repeat',
      'repeat',
      'repeat',
      'repeat',
    ]);
    expect(new Set(answers.map((step) => step.answer)).size).toBe(1);
    expect(renew(state, answers[0]!.answer!, start + 15 * 60 * second).renewal.kind).toBe('rotate');
  });

  it('tells a secret retired moments ago from an older one', () => {
    const first = generateRefreshSecret({ userPublicId });
    const { next: state } = renew(freshState(first), first, start);
    const at = (now: number) => isJustRetiredSecret({ state, refreshSecret: first, now });
    expect(at(start + second)).toBe(true);
    expect(at(start + REFRESH_TOKEN_REUSE_GRACE_MS)).toBe(false);
    expect(isJustRetiredSecret({ state, refreshSecret: 'another', now: start + second })).toBe(
      false,
    );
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
