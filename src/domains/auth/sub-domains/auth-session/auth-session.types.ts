/** Insert payload accepted by {@link AuthSessionRepository.create}; `public_id` is generated server-side, so only the user link, token hash, network metadata, and expiry are required. */
export interface AuthSessionCreateData {
  user_id: number;
  token_hash: string;
  refresh_token_hash: string;
  ip_address: string;
  user_agent?: string;
  expires_at: Date;
  /** Set when the session is created by the MFA login challenge (second factor proven). */
  mfa_verified_at?: Date;
}

/**
 * The bounds a live session sits inside at one moment — what `POST /auth/refresh` still accepts.
 * Built by `sessionLiveThresholds(now)` in `session-lifetime.ts`; a session is live when it was
 * created after `createdAfter`, its `expires_at` is after `now` and it was last active after
 * `lastActiveAfter`.
 */
export interface SessionLiveThresholds {
  /** The moment the bounds are taken at. */
  now: Date;
  /** `now` minus `AUTH_SESSION_ABSOLUTE_TIMEOUT_SECONDS`: a session created at or before it has reached its absolute lifetime. */
  createdAfter: Date;
  /** `now` minus `AUTH_SESSION_IDLE_TIMEOUT_SECONDS`: a session last active at or before it has been idle too long. */
  lastActiveAfter: Date;
}

/** A refresh secret the session moved past: its hash, and when (ISO 8601). */
export interface RetiredRefreshToken {
  hash: string;
  retired_at: string;
}
