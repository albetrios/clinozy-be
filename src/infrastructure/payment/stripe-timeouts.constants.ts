/**
 * Most time (ms) one attempt of a short Stripe call may take — the reads, the void and the cancel
 * that end an unpaid subscription, made one after the other while its lock is held. Such a call is
 * not repeated by the SDK, except once when Stripe closed the connection.
 */
export const STRIPE_SHORT_CALL_TIMEOUT_MS = 10_000;
