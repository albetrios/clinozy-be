import { createHash, timingSafeEqual } from 'node:crypto';
import {
  generateNextRefreshSecret,
  isSuccessorOfRefreshSecret,
} from '@/domains/auth/auth.http.util.js';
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
  /** The newest secret answered. */
  refresh_token_hash: string | null;
  /** The secret last accepted: the newest one, and any answered before it, follow this one. */
  previous_refresh_token_hash: string | null;
  refresh_token_rotated_at: Date | null;
}

/** What a presented secret does to its session. */
export type SessionRenewal =
  /** The session moves on: the presented secret becomes the last accepted one. */
  | { kind: 'rotate'; refreshSecret: string }
  /** The last accepted secret again, moments later: one more answer, the session stays there. */
  | { kind: 'repeat'; refreshSecret: string }
  /** No secret of this step: a replay, or never this session's. */
  | { kind: 'refused' };

/**
 * Decides one renewal from the session's row and the secret presented for it.
 *
 * @remarks
 * - **Algorithm:** the secret last accepted may be presented again for
 *   {@link REFRESH_TOKEN_REUSE_GRACE_MS} — its answer was lost — and every repeat gets a successor
 *   of its own. The browser keeps one of them, whichever; the first one presented moves the session
 *   on, and from then on the others and the secret before them are refused. So lost answers never
 *   end a session, while two holders of one session part at the first repeat: once either renews
 *   with its successor, the other's is a replay.
 * - **Failure modes:** none thrown; `refused` leaves the caller to tell a replay from an invention.
 * - **Side effects:** none. Call it with the row locked, so two successors never both move it on.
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
  const {
    refresh_token_hash: newestHash,
    previous_refresh_token_hash: acceptedHash,
    refresh_token_rotated_at: acceptedAt,
  } = state;
  if (newestHash === null) return { kind: 'refused' };
  const presentedHash = hashRefreshSecret(refreshSecret);
  const answer = () =>
    generateNextRefreshSecret({ userPublicId, previousSecretHash: presentedHash });

  if (
    refreshHashesEqual({ left: newestHash, right: presentedHash }) ||
    (acceptedHash !== null &&
      isSuccessorOfRefreshSecret({
        userPublicId,
        refreshSecret,
        previousSecretHash: acceptedHash,
      }))
  ) {
    return { kind: 'rotate', refreshSecret: answer() };
  }
  if (
    acceptedHash !== null &&
    refreshHashesEqual({ left: acceptedHash, right: presentedHash }) &&
    acceptedAt !== null &&
    acceptedAt.getTime() > now - REFRESH_TOKEN_REUSE_GRACE_MS
  ) {
    return { kind: 'repeat', refreshSecret: answer() };
  }
  return { kind: 'refused' };
}
