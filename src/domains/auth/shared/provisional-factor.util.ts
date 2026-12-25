import type { Redis } from 'ioredis';
import { ForbiddenError } from '@/shared/errors/index.js';
import {
  findRecentStepUpFactor,
  type StepUpFactor,
} from '@/shared/utils/auth/recent-step-up.util.js';
import { PROVISIONAL_FACTOR_PERIOD_SECONDS } from '@/shared/constants/security.constants.js';
import { MILLISECONDS_PER_SECOND } from '@/shared/constants/ttl.constants.js';

/**
 * The step-up windows under which a newly added second factor is NOT settled (A-1): an email code,
 * or an authenticator app that is not settled itself.
 *
 * @remarks
 * - **Notes:** a factor added under `password` or `mfa` (a settled factor) is settled at once; a
 *   session with no readable window is not settled either — {@link provisionalFieldsForEnrollment}
 *   fails closed there.
 */
const PROVISIONAL_ENROLLMENT_WINDOW_FACTORS: readonly StepUpFactor[] = [
  'email_code',
  'provisional_mfa',
];

/** The two "not settled" marks a second factor carries (both `null` = settled). */
type ProvisionalFactorMarks = {
  provisional_until: Date | null;
  enrolled_on_session_public_id: string | null;
};

/** The marks to store on a second factor added now: both set (not settled) or neither (settled). */
type ProvisionalEnrollmentFields = {
  provisional_until?: Date;
  enrolled_on_session_public_id?: string;
};

/**
 * Whether a second factor is still provisional for a step-up on `sessionPublicId` (A-1): it was
 * added under a not-settling window and its `provisional_until` has not passed, or this is the
 * session that added it.
 *
 * @remarks
 * - **Algorithm:** no `provisional_until` → settled; a future `provisional_until` → provisional; a
 *   past one → provisional only on the session that added it (or when the session is unknown).
 * - **Failure modes:** none — pure; fails closed (provisional) on an unknown session.
 * - **Side effects:** none.
 * - **Notes:** `enrolled_on_session_public_id` is a plain value: once retention deletes that session
 *   it never matches again.
 */
export function isProvisionalFactor({
  factor,
  sessionPublicId,
  now = new Date(),
}: {
  factor: ProvisionalFactorMarks;
  sessionPublicId: string | undefined;
  now?: Date;
}): boolean {
  if (factor.provisional_until === null) return false;
  if (factor.provisional_until > now) return true;
  return sessionPublicId === undefined || factor.enrolled_on_session_public_id === sessionPublicId;
}

/**
 * The "not settled" marks for a second factor added now on `sessionPublicId` (A-1).
 *
 * @remarks
 * - **Algorithm:** reads the session's step-up window; under `password` or `mfa` returns `{}`
 *   (settled at once); under one of {@link PROVISIONAL_ENROLLMENT_WINDOW_FACTORS} — or with no
 *   readable window (fail closed) — returns `provisional_until` = now +
 *   `PROVISIONAL_FACTOR_PERIOD_SECONDS` (72 hours) and `enrolled_on_session_public_id` = this session.
 * - **Failure modes:** `ForbiddenError('errors:recentStepUpRequired')` without a session id — the
 *   marks bind the factor to its session, and the enrollment routes' step-up gate already refuses a
 *   token without one.
 * - **Side effects:** one Redis read (the step-up sentinel).
 * - **Notes:** without `provisional_mfa` in the list, a stolen session with brief mailbox access
 *   could add app A under an email code, verify with it and add app B, which was then settled at
 *   once and opened a strong window.
 */
export async function provisionalFieldsForEnrollment({
  redis,
  userPublicId,
  sessionPublicId,
  now = new Date(),
}: {
  redis: Redis;
  userPublicId: string;
  sessionPublicId: string | undefined;
  now?: Date;
}): Promise<ProvisionalEnrollmentFields> {
  if (!sessionPublicId) {
    throw new ForbiddenError('errors:recentStepUpRequired').withReason('recent_step_up_required');
  }
  const stepUpFactor = await findRecentStepUpFactor({ redis, userPublicId, sessionPublicId });
  if (stepUpFactor !== undefined && !PROVISIONAL_ENROLLMENT_WINDOW_FACTORS.includes(stepUpFactor)) {
    return {};
  }
  return {
    provisional_until: new Date(
      now.getTime() + PROVISIONAL_FACTOR_PERIOD_SECONDS * MILLISECONDS_PER_SECOND,
    ),
    enrolled_on_session_public_id: sessionPublicId,
  };
}
