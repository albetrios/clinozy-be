import { createHash, timingSafeEqual } from 'node:crypto';
import { deriveNextRefreshSecret, generateRefreshSecret } from '@/domains/auth/auth.http.util.js';
import {
  MAX_RETIRED_REFRESH_TOKENS,
  REFRESH_TOKEN_REUSE_GRACE_MS,
} from '@/shared/constants/security.constants.js';
import type { RetiredRefreshToken } from './auth-session.types.js';

/** The hash a refresh secret is stored and compared as. */
export function hashRefreshSecret(refreshSecret: string): string {
  return createHash('sha256').update(refreshSecret).digest('hex');
}

/** Constant-time equality of two hex digests (equal length when both are SHA-256 hex). */
export function refreshHashesEqual({ left, right }: { left: string; right: string }): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

/** The renewal state of a session row — what {@link resolveSessionRenewal} reads. */
export interface SessionRenewalState {
  refresh_token_hash: string | null;
  retired_refresh_tokens: RetiredRefreshToken[];
  previous_refresh_token_hash: string | null;
  refresh_token_rotated_at: Date | null;
}

/** What a presented secret does to its session. */
export type SessionRenewal =
  /** The session moves on: `refreshSecret` becomes current, the one it replaces joins the list. */
  | { kind: 'rotate'; refreshSecret: string; retiredRefreshTokens: RetiredRefreshToken[] }
  /** The session already moved on: the answer carries its current secret again, nothing moves. */
  | { kind: 'repeat'; refreshSecret: string }
  /** Neither current nor recently retired: a replay, or never this session's. */
  | { kind: 'refused' };

/** The retired secrets still inside the window at `now`, oldest first. */
function recentlyRetired({
  state,
  now,
}: {
  state: SessionRenewalState;
  now: number;
}): RetiredRefreshToken[] {
  const listed = [...state.retired_refresh_tokens];
  // A renewal answered by the release before the list wrote only the two single columns.
  const previousHash = state.previous_refresh_token_hash;
  if (
    previousHash !== null &&
    state.refresh_token_rotated_at !== null &&
    !listed.some((entry) => entry.hash === previousHash)
  ) {
    listed.push({ hash: previousHash, retired_at: state.refresh_token_rotated_at.toISOString() });
  }
  return listed.filter(
    (entry) => Date.parse(entry.retired_at) > now - REFRESH_TOKEN_REUSE_GRACE_MS,
  );
}

/**
 * Decides one renewal from the session's row and the secret presented for it.
 *
 * @remarks
 * - **Algorithm:** the current secret rotates to its derived successor. One retired within
 *   {@link REFRESH_TOKEN_REUSE_GRACE_MS} is a repeat: its successors are derived one by one until one
 *   is the current secret, which the answer carries again. Whichever answer the browser keeps, its
 *   cookie is then the session's current one. When no successor is current — the release before this
 *   one, or another encryption key, minted it — the session moves on to a fresh secret instead.
 * - **Failure modes:** none thrown; `refused` leaves the caller to tell a replay from an invention.
 * - **Side effects:** none. Call it with the row locked, so two repeats never both rotate.
 */
export function resolveSessionRenewal({
  state,
  userPublicId,
  refreshSecret,
  now,
}: {
  state: SessionRenewalState;
  userPublicId: string;
  refreshSecret: string;
  now: number;
}): SessionRenewal {
  const currentHash = state.refresh_token_hash;
  if (currentHash === null) return { kind: 'refused' };
  const presentedHash = hashRefreshSecret(refreshSecret);
  const retired = recentlyRetired({ state, now });
  const rotateTo = (nextSecret: string): SessionRenewal => ({
    kind: 'rotate',
    refreshSecret: nextSecret,
    retiredRefreshTokens: [
      ...retired,
      { hash: currentHash, retired_at: new Date(now).toISOString() },
    ].slice(-MAX_RETIRED_REFRESH_TOKENS),
  });

  if (refreshHashesEqual({ left: currentHash, right: presentedHash })) {
    return rotateTo(deriveNextRefreshSecret({ userPublicId, refreshSecret }));
  }
  if (!retired.some((entry) => refreshHashesEqual({ left: entry.hash, right: presentedHash }))) {
    return { kind: 'refused' };
  }
  // Every secret between the presented one and the current one was retired after it, so it is still
  // on the list: the walk is never longer than that.
  let successor = refreshSecret;
  for (const _step of retired) {
    successor = deriveNextRefreshSecret({ userPublicId, refreshSecret: successor });
    if (refreshHashesEqual({ left: hashRefreshSecret(successor), right: currentHash })) {
      return { kind: 'repeat', refreshSecret: successor };
    }
  }
  return rotateTo(generateRefreshSecret({ userPublicId }));
}
