import type {
  PaymentRetryFailureReason,
  PaymentRetryStatus,
  PlanAccess,
  PlanAccessState,
} from './subscription.types.js';

/** The three {@link PlanAccessState} values of a clinic's plan access, by name (owner decision D3). */
export const PLAN_ACCESS_STATE = {
  ACTIVE: 'active',
  GRACE: 'grace',
  READ_ONLY: 'read_only',
} as const satisfies Record<string, PlanAccessState>;

/** The plan access of a clinic that may write and has no grace running. */
export const ACTIVE_PLAN_ACCESS: Readonly<PlanAccess> = Object.freeze({
  state: PLAN_ACCESS_STATE.ACTIVE,
  graceEndsAt: null,
});

/**
 * Statuses in which the organization's paid plan needs a card on file: removing its only card is
 * refused `409 default_card_in_use` — a trial too, whose end would then have
 * nothing to charge.
 */
export const CARD_REQUIRED_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'ACTIVE',
  'PAST_DUE',
  'UNPAID',
  'TRIALING',
]);

/**
 * Shape of the `{payment_method_id}` path parameter: Stripe's card id —
 * `pm_` and 1–250 letters and digits. A non-entity parameter (cards live only in Stripe); ownership
 * is checked against the organization's customer.
 */
export const PAYMENT_METHOD_ID_PATTERN = /^pm_[A-Za-z0-9]{1,250}$/;

/**
 * Statuses in which a subscription's failed payment may be retried: past due or unpaid. Any other status — active, trialing, incomplete
 * or ended — is refused `409 subscription_not_past_due`.
 */
export const PAYMENT_RETRY_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'PAST_DUE',
  'UNPAID',
]);

/** The three {@link PaymentRetryStatus} values of a payment retry's answer, by name. */
export const PAYMENT_RETRY_STATUS = {
  PAID: 'paid',
  FAILED: 'failed',
  REQUIRES_ACTION: 'requires_action',
} as const satisfies Record<string, PaymentRetryStatus>;

/** The {@link PaymentRetryFailureReason} values, by name. */
export const PAYMENT_RETRY_FAILURE_REASON = {
  DECLINED: 'declined',
  INSUFFICIENT_FUNDS: 'insufficient_funds',
  EXPIRED_CARD: 'expired_card',
  INCORRECT_CVC: 'incorrect_cvc',
  PROCESSING_ERROR: 'processing_error',
  NO_PAYMENT_METHOD: 'no_payment_method',
} as const satisfies Record<string, PaymentRetryFailureReason>;
