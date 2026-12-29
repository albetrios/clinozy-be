import { createHash, timingSafeEqual } from 'node:crypto';
import { deriveNextRefreshSecret } from '@/domains/auth/auth.http.util.js';
import { REFRESH_TOKEN_REUSE_GRACE_MS } from '@/shared/constants/security.constants.js';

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
  previous_refresh_token_hash: string | null;
  refresh_token_rotated_at: Date | null;
}

/** What a presented secret does to its session. */
export type SessionRenewal =
  /** The session moves on to `refreshSecret`; the current one becomes the previous one. */
  | { kind: 'rotate'; refreshSecret: string }
  /** The session moved on moments ago: the answer carries its current secret, nothing moves. */
  | { kind: 'repeat'; refreshSecret: string }
  /**
   * The previous secret, moments after a renewal whose successor this server cannot name (the
   * release before this one, or another encryption key, minted it): `refreshSecret` replaces that
   * successor, and the presented secret stays the previous one so its next repeat finds it.
   */
  | { kind: 'replace'; refreshSecret: string }
  /** Neither the current secret nor the one just retired: a replay, or never this session's. */
  | { kind: 'refused' };

/** Whether the session's last rotation is inside the window at `now`. */
function rotatedMomentsAgo({ state, now }: { state: SessionRenewalState; now: number }): boolean {
  const rotatedAt = state.refresh_token_rotated_at;
  return rotatedAt !== null && rotatedAt.getTime() > now - REFRESH_TOKEN_REUSE_GRACE_MS;
}

/** Whether `refreshSecret` is the one the session retired moments ago: a repeat, never a theft. */
export function isJustRetiredSecret({
  state,
  refreshSecret,
  now,
}: {
  state: SessionRenewalState;
  refreshSecret: string;
  now: number;
}): boolean {
  const previousHash = state.previous_refresh_token_hash;
  return (
    previousHash !== null &&
    rotatedMomentsAgo({ state, now }) &&
    refreshHashesEqual({ left: previousHash, right: hashRefreshSecret(refreshSecret) })
  );
}

/**
 * Decides one renewal from the session's row and the secret presented for it.
 *
 * @remarks
 * - **Algorithm:** a session moves to a new secret at most once per
 *   {@link REFRESH_TOKEN_REUSE_GRACE_MS}. Inside that window every renewal — with the current secret
 *   or with the one it replaced — is answered with the current one, so answers may be lost, repeated
 *   or arrive out of order and the browser still ends up holding it. The server stores only hashes;
 *   it names the current secret again because each is derived from the one before
 *   ({@link deriveNextRefreshSecret}). One rotation per window is also why remembering a single
 *   previous secret is enough.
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
  const successor = deriveNextRefreshSecret({ userPublicId, refreshSecret });

  if (refreshHashesEqual({ left: currentHash, right: hashRefreshSecret(refreshSecret) })) {
    return rotatedMomentsAgo({ state, now })
      ? { kind: 'repeat', refreshSecret }
      : { kind: 'rotate', refreshSecret: successor };
  }
  if (!isJustRetiredSecret({ state, refreshSecret, now })) return { kind: 'refused' };
  return refreshHashesEqual({ left: currentHash, right: hashRefreshSecret(successor) })
    ? { kind: 'repeat', refreshSecret: successor }
    : { kind: 'replace', refreshSecret: successor };
}
