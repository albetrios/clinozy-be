import Stripe from 'stripe';
import { globalAgent as httpsGlobalAgent } from 'node:https';
import { env } from '@/shared/config/env.config.js';
import { PAGINATION } from '@/shared/constants/pagination.constants.js';
import { buildOutboundCallOptions, outboundCall } from '@/infrastructure/outbound/index.js';
import { omitUndefined } from '@/shared/utils/validation/omit-undefined.util.js';
import { isStripeResourceMissing } from '@/infrastructure/payment/stripe-error.util.js';
import { STRIPE_SHORT_CALL_TIMEOUT_MS } from '@/infrastructure/payment/stripe-timeouts.constants.js';
import {
  readStripeCardDisplay,
  type StripeCardDisplay,
} from '@/infrastructure/payment/stripe-card.util.js';

/** Pinned Stripe API version — bump deliberately and verify against Stripe's changelog. */
const STRIPE_API_VERSION = '2026-12-16.endive';
/** SDK-level network retries for Stripe calls (mutations additionally pass an idempotency key). */
const STRIPE_MAX_NETWORK_RETRIES = 2;

/** The request options of a call bounded by {@link STRIPE_SHORT_CALL_TIMEOUT_MS} and not retried by the SDK. */
function shortStripeCall(): { timeout: number; maxNetworkRetries: number } {
  return {
    timeout: Math.min(env.STRIPE_HTTP_TIMEOUT_MS, STRIPE_SHORT_CALL_TIMEOUT_MS),
    maxNetworkRetries: 0,
  };
}

let stripeInstance: Stripe | null = null;

/**
 * Nock intercepts `fetch` (undici) faithfully. Through Stripe's default `NodeHttpClient`, nock 15
 * hands an intercepted connection error back raw (`ERR_NOCK_NO_MATCH`) instead of as a
 * `StripeConnectionError`, and nock 14 could hang it (stripe-node#2211, nock#2785). The contract-test
 * harness is the only caller that sets `CONTRACT_TESTS_ENABLED=true`; use the fetch-based client only
 * there so production keeps the Node HTTP stack.
 */
function shouldUseStripeFetchHttpClientForContractOutboundTests(): boolean {
  return process.env.CONTRACT_TESTS_ENABLED === 'true';
}

/**
 * Get the singleton Stripe client instance.
 * Throws if STRIPE_SECRET_KEY is not configured.
 */
export function getStripeClient(): Stripe {
  if (stripeInstance) return stripeInstance;

  const secretKey = env.STRIPE_SECRET_KEY;
  if (!secretKey) {
    throw new Error('STRIPE_SECRET_KEY is not configured');
  }

  const optionalOutboundHttpClientForContractTests =
    shouldUseStripeFetchHttpClientForContractOutboundTests()
      ? {
          httpClient: Stripe.createFetchHttpClient((...arguments_: Parameters<typeof fetch>) =>
            fetch(...arguments_),
          ),
        }
      : {};

  stripeInstance = new Stripe(secretKey, {
    apiVersion: STRIPE_API_VERSION,
    typescript: true,
    maxNetworkRetries: STRIPE_MAX_NETWORK_RETRIES,
    timeout: env.STRIPE_HTTP_TIMEOUT_MS,
    // The SDK's private agent ignores Node's managed proxy configuration. Reuse the platform
    // HTTPS agent so NODE_USE_ENV_PROXY also applies to Stripe's production HTTP transport.
    httpAgent: httpsGlobalAgent,
    ...optionalOutboundHttpClientForContractTests,
  });

  return stripeInstance;
}

/**
 * Check if Stripe is configured and ready.
 */
export function isStripeConfigured(): boolean {
  return Boolean(env.STRIPE_SECRET_KEY);
}

/** True when HTTP Stripe webhook ingress can verify signatures. */
export function isStripeWebhookIngressConfigured(): boolean {
  return Boolean(env.STRIPE_WEBHOOK_SECRET);
}

// ── Customer helpers ──────────────────────────────────────────

/**
 * Creates a Stripe customer via `customers.create`. Wrapped in {@link outboundCall} for
 * the shared circuit breaker, timeout, and error classification; `Stripe.errors.StripeError`
 * is rethrown unwrapped so domain code can branch on Stripe-specific codes.
 */
export async function createStripeCustomer(options: {
  email: string;
  name: string;
  metadata?: Record<string, string>;
  requestId?: string;
  idempotencyKey?: string;
}): Promise<Stripe.Customer> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        // A deterministic idempotency key prevents a retried subscription-create (which mints the
        // customer when the organization has none) from creating a SECOND Stripe customer if a prior
        // attempt created the customer in Stripe but died before the local organization row committed.
        return stripe.customers.create(
          omitUndefined({
            email: options.email,
            name: options.name,
            metadata: options.metadata,
          }),
          options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

/**
 * Retrieves a Stripe customer by id. Returns `null` for both deleted customers and
 * `resource_missing` lookups so callers do not need to special-case 404s; other Stripe
 * errors propagate unwrapped.
 */
export async function getStripeCustomer({
  customerId,
  requestId,
}: {
  customerId: string;
  requestId?: string | undefined;
}): Promise<Stripe.Customer | null> {
  const stripe = getStripeClient();
  try {
    return await outboundCall(
      buildOutboundCallOptions({
        name: 'stripe',
        requestId,
        enforceAbortTimeout: false,
        rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
        operation: async () => {
          const customer = await stripe.customers.retrieve(customerId);
          if (customer.deleted) return null;
          return customer as Stripe.Customer;
        },
      }),
    );
  } catch (error) {
    if (
      error instanceof Stripe.errors.StripeInvalidRequestError &&
      error.code === 'resource_missing'
    ) {
      return null;
    }
    throw error;
  }
}

/**
 * Fetches a fully-formed Stripe event by id — used by the webhook reclaim worker to
 * re-process events whose payloads are missing from the local ledger.
 */
export async function retrieveStripeEvent({
  stripeEventId,
  requestId,
}: {
  stripeEventId: string;
  requestId?: string | undefined;
}): Promise<Stripe.Event> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      // sec-Q5 + sec-re-15: the BullMQ webhook worker calls this per attempt.
      // Under Stripe latency or a regional outage, every retry of every queued
      // event piled a new outbound call onto an already-stressed Stripe API.
      // Stripe's RequestOptions are the only place we can actually bind the
      // retrieve to a single attempt and a per-request timeout — the SDK does
      // not thread our AbortSignal into the underlying HTTP call, so the prior
      // `enforceAbortTimeout: true` combined with the client-level
      // `maxNetworkRetries: 2` meant ONE worker attempt could still take up to
      // 3 × STRIPE_HTTP_TIMEOUT_MS, in direct contradiction of the comment.
      // Overriding both at the call site caps the bad-day contribution at the
      // configured outbound-call window for real.
      enforceAbortTimeout: true,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        return stripe.events.retrieve(stripeEventId, undefined, {
          timeout: env.STRIPE_HTTP_TIMEOUT_MS,
          maxNetworkRetries: 0,
        });
      },
    }),
  );
}

/**
 * Lists the most recent Stripe events created at or after `createdGteSeconds` (a single bounded
 * page, newest first). Used by the catch-up worker to recover events that never reached the local
 * ledger — e.g. webhooks dropped while the API was down longer than the signature tolerance window.
 *
 * @remarks
 * - **Algorithm:** one `events.list({ created: { gte }, limit })` page (`limit` ≤ 100). The sweep is
 *   idempotent: any event still missing after a page boundary is recovered on the next run.
 * - **Failure modes:** Stripe errors are rethrown through {@link outboundCall} so the BullMQ job
 *   retries/backs off; the per-attempt timeout + `maxNetworkRetries: 0` bound the bad-day cost.
 * - **Side effects:** one outbound Stripe API call per invocation.
 */
export async function listRecentStripeEvents(options: {
  createdGteSeconds: number;
  limit: number;
  requestId?: string;
}): Promise<Stripe.Event[]> {
  const { createdGteSeconds, limit, requestId } = options;
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      enforceAbortTimeout: true,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const page = await stripe.events.list(
          { created: { gte: createdGteSeconds }, limit },
          { timeout: env.STRIPE_HTTP_TIMEOUT_MS, maxNetworkRetries: 0 },
        );
        return page.data;
      },
    }),
  );
}

// ── Subscription helpers ──────────────────────────────────────

/** Retrieve current authoritative subscription state when second-resolution events cannot be ordered. */
export async function retrieveStripeSubscriptionSnapshot(
  subscriptionId: string,
): Promise<Stripe.Subscription> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      enforceAbortTimeout: true,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () =>
        getStripeClient().subscriptions.retrieve(subscriptionId, undefined, {
          timeout: env.STRIPE_HTTP_TIMEOUT_MS,
          maxNetworkRetries: 0,
        }),
    }),
  );
}

/**
 * Creates a Stripe subscription in `default_incomplete` payment behaviour so the
 * platform can confirm the first PaymentIntent client-side before activation. The card that pays
 * it becomes the subscription's default (`save_default_payment_method`, off at Stripe unless
 * asked for): without it the first renewal would have no card to charge. Passes a
 * Stripe-native idempotency key when provided to make retries safe across HTTP attempts.
 */
export async function createStripeSubscription(options: {
  customerId: string;
  priceId: string;
  /** Seats billed from the first invoice; Stripe's default (1) when omitted. */
  quantity?: number;
  trialEnd?: number;
  metadata?: Record<string, string>;
  idempotencyKey?: string;
  requestId?: string;
}): Promise<Stripe.Subscription> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        return stripe.subscriptions.create(
          omitUndefined({
            customer: options.customerId,
            items: [omitUndefined({ price: options.priceId, quantity: options.quantity })],
            trial_end: options.trialEnd,
            metadata: options.metadata,
            payment_behavior: 'default_incomplete' as const,
            payment_settings: { save_default_payment_method: 'on_subscription' as const },
          }),
          options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

/**
 * Cancels a Stripe subscription. By default schedules cancellation at the end of the
 * current billing period (`cancel_at_period_end: true`); pass `false` to cancel
 * immediately and stop further proration. `isShortCall` bounds an immediate cancel made under a lock.
 */
export async function cancelStripeSubscription({
  subscriptionId,
  cancelAtPeriodEnd = true,
  options,
}: {
  subscriptionId: string;
  cancelAtPeriodEnd?: boolean | undefined;
  options?: { requestId?: string; idempotencyKey?: string; isShortCall?: boolean } | undefined;
}): Promise<Stripe.Subscription> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        if (cancelAtPeriodEnd) {
          return stripe.subscriptions.update(
            subscriptionId,
            {
              cancel_at_period_end: true,
            },
            options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
          );
        }
        return stripe.subscriptions.cancel(
          subscriptionId,
          {},
          {
            ...(options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : {}),
            ...(options?.isShortCall ? shortStripeCall() : {}),
          },
        );
      },
    }),
  );
}

/**
 * Reverses a pending period-end cancellation by clearing `cancel_at_period_end`. No-op
 * on Stripe's side if the subscription was never scheduled to cancel.
 */
export async function resumeStripeSubscription({
  subscriptionId,
  options,
}: {
  subscriptionId: string;
  options?: { requestId?: string; idempotencyKey?: string } | undefined;
}): Promise<Stripe.Subscription> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        return stripe.subscriptions.update(
          subscriptionId,
          {
            cancel_at_period_end: false,
          },
          options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

/**
 * Updates a Stripe subscription's price and/or metadata. When `priceId` is set the
 * current subscription item is retrieved first so the swap targets the existing line
 * item (avoids creating a second item alongside the original).
 */
export async function updateStripeSubscription({
  subscriptionId,
  options,
}: {
  subscriptionId: string;
  options: {
    priceId?: string;
    metadata?: Record<string, string>;
    requestId?: string;
    idempotencyKey?: string;
  };
}): Promise<Stripe.Subscription> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const params: Stripe.SubscriptionUpdateParams = {};

        if (options.priceId) {
          const subscription = await stripe.subscriptions.retrieve(subscriptionId);
          const itemId = subscription.items.data[0]?.id;
          if (itemId) {
            params.items = [{ id: itemId, price: options.priceId }];
          }
        }

        if (options.metadata) {
          params.metadata = options.metadata;
        }

        return stripe.subscriptions.update(
          subscriptionId,
          params,
          options.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

/**
 * Updates the seat quantity on a Stripe subscription's primary line item (REQ-4). Retrieves the
 * subscription first so the quantity is applied to the existing item (no second line item), then
 * patches `items: [{ id, quantity }]`. Forwards a Stripe-native idempotency key when provided so
 * a retried sync is safe.
 *
 * @remarks
 * - **Algorithm:** `subscriptions.retrieve` → take `items.data[0].id` → `subscriptions.update`
 *   with `[{ id, quantity }]` + `proration_behavior: 'create_prorations'` so a mid-cycle seat
 *   change prorates. No-op (returns the retrieved subscription) when the subscription has no item.
 * - **Failure modes:** Stripe errors propagate unwrapped through {@link outboundCall} (the caller —
 *   a BullMQ worker — relies on retry/backoff).
 * - **Side effects:** two outbound Stripe API calls (retrieve + update).
 */
export async function updateStripeSubscriptionQuantity({
  subscriptionId,
  quantity,
  options,
}: {
  subscriptionId: string;
  quantity: number;
  options?: { requestId?: string; idempotencyKey?: string } | undefined;
}): Promise<Stripe.Subscription> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const subscription = await stripe.subscriptions.retrieve(subscriptionId);
        const itemId = subscription.items.data[0]?.id;
        if (!itemId) {
          return subscription;
        }
        return stripe.subscriptions.update(
          subscriptionId,
          {
            items: [{ id: itemId, quantity }],
            proration_behavior: 'create_prorations',
          },
          options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

// ── Invoices & payment methods (Stripe proxy) ─────────────────

/**
 * Lists Stripe invoices for a billing customer (newest first), one cursor page.
 *
 * @remarks
 * - **Algorithm:** a single `invoices.list` page using Stripe's own cursor pagination — `limit`
 *   (1–100) plus `starting_after` (a Stripe invoice id `in_*`). Returns the page rows and Stripe's
 *   `has_more` flag so the caller can mint a `next` cursor without a count.
 * - **Notes:** the caller derives the next cursor from the last row's `id`; Stripe orders newest
 *   first, so paging walks backwards in time.
 */
export async function listStripeInvoices({
  customerId,
  options,
}: {
  customerId: string;
  options?: { limit?: number; startingAfter?: string; requestId?: string } | undefined;
}): Promise<{ data: Stripe.Invoice[]; has_more: boolean }> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const page = await stripe.invoices.list(
          {
            customer: customerId,
            limit: options?.limit ?? PAGINATION.DEFAULT_LIMIT,
            ...(options?.startingAfter ? { starting_after: options.startingAfter } : {}),
          },
          { timeout: env.STRIPE_HTTP_TIMEOUT_MS, maxNetworkRetries: 0 },
        );
        return { data: page.data, has_more: page.has_more };
      },
    }),
  );
}

/**
 * The Stripe request options of one call in a multi-call operation: the client's
 * `X-Idempotency-Key` plus the call's own suffix, so each Stripe call keeps its own idempotency key;
 * none when the client sent no key.
 */
function suffixedIdempotencyKey({
  idempotencyKey,
  suffix,
}: {
  idempotencyKey: string | undefined;
  suffix: string;
}): { idempotencyKey: string } | undefined {
  return idempotencyKey ? { idempotencyKey: `${idempotencyKey}:${suffix}` } : undefined;
}

/**
 * A Stripe subscription's latest invoice and whether Stripe has a payment method to charge it with
 * — the read behind the payment retry.
 */
export type StripeSubscriptionLatestInvoice = {
  /** The subscription's `latest_invoice` (expanded), or `null` when it has none. */
  invoice: Stripe.Invoice | null;
  /**
   * Whether a paying method is on file, in Stripe's own order: the invoice's default, the
   * subscription's, then the customer's invoice default or default source. A customer left
   * unexpanded answers `true`: Stripe decides.
   */
  hasPaymentMethod: boolean;
  /** The card of that method, `null` when there is none or it is not a card. */
  card: StripeCardDisplay | null;
};

/**
 * What Stripe would charge a subscription's invoice with: the first reference set, in Stripe's own
 * order — the invoice's `default_payment_method` / `default_source`, the subscription's, then the
 * customer's invoice default or default source (the customer expanded). `undefined` when none is set.
 */
function paymentMethodToCharge({
  subscription,
  invoice,
}: {
  subscription: Stripe.Subscription;
  invoice: Stripe.Invoice | null;
}): unknown {
  const customer =
    typeof subscription.customer === 'string' || subscription.customer.deleted
      ? null
      : subscription.customer;
  return [
    invoice?.default_payment_method,
    invoice?.default_source,
    subscription.default_payment_method,
    subscription.default_source,
    customer?.invoice_settings?.default_payment_method,
    customer?.default_source,
  ].find((reference) => reference !== null && reference !== undefined);
}

/**
 * Retrieves a Stripe subscription's latest invoice, with whether a payment method is on file to pay
 * it — the first of the payment retry's two Stripe calls.
 *
 * @remarks
 * - **Algorithm:** one `subscriptions.retrieve` expanding `latest_invoice`, `customer` and the three
 *   default payment methods, so the invoice's status, id and `hosted_invoice_url` and the card Stripe
 *   would charge come back in the same answer.
 * - **Failure modes:** Stripe's errors propagate unwrapped through {@link outboundCall} — a
 *   subscription Stripe no longer has is `resource_missing` (the caller's `409`).
 * - **Side effects:** none — a read, bounded by `STRIPE_HTTP_TIMEOUT_MS` and not retried by the SDK.
 */
export async function retrieveStripeSubscriptionLatestInvoice({
  subscriptionId,
  requestId,
}: {
  subscriptionId: string;
  requestId?: string | undefined;
}): Promise<StripeSubscriptionLatestInvoice> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const subscription = await stripe.subscriptions.retrieve(
          subscriptionId,
          {
            expand: [
              'latest_invoice',
              'latest_invoice.default_payment_method',
              'default_payment_method',
              'customer',
              'customer.invoice_settings.default_payment_method',
            ],
          },
          { timeout: env.STRIPE_HTTP_TIMEOUT_MS, maxNetworkRetries: 0 },
        );
        const latestInvoice = subscription.latest_invoice;
        const invoice = latestInvoice && typeof latestInvoice !== 'string' ? latestInvoice : null;
        const paymentMethod = paymentMethodToCharge({ subscription, invoice });
        return {
          invoice,
          hasPaymentMethod:
            paymentMethod !== undefined || typeof subscription.customer === 'string',
          card: readStripeCardDisplay(paymentMethod),
        };
      },
    }),
  );
}

/**
 * Pays an open (or uncollectible) Stripe invoice with its default payment method — the second of the
 * payment retry's two Stripe calls. No
 * `payment_method` is passed, so Stripe charges the default card; the caller's key is forwarded as
 * Stripe's native idempotency key.
 *
 * @remarks
 * - **Algorithm:** one `invoices.pay(invoiceId, {})` under `idempotencyKey`. Stripe's default
 *   `off_session` is kept.
 * - **Failure modes:** a refused card is a `StripeCardError` (its `decline_code`); a payment that
 *   needs the card holder's authentication answers an error whose `code` is
 *   `invoice_payment_intent_requires_action`; both propagate unwrapped for the caller to map. A
 *   card refusal never counts against the `stripe` circuit (`countsStripeErrorAsCircuitFailure`).
 * - **Side effects:** charges the customer's default payment method. The same key replays Stripe's
 *   first answer, the refusal included, so a second try needs a new key.
 */
export async function payStripeInvoice({
  invoiceId,
  options,
}: {
  invoiceId: string;
  options?: { requestId?: string; idempotencyKey?: string } | undefined;
}): Promise<Stripe.Invoice> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        return stripe.invoices.pay(
          invoiceId,
          {},
          options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

/**
 * Lists card payment methods saved on a Stripe customer.
 */
export async function listStripePaymentMethods({
  customerId,
  options,
}: {
  customerId: string;
  options?: { requestId?: string } | undefined;
}): Promise<Stripe.PaymentMethod[]> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const page = await stripe.paymentMethods.list(
          {
            customer: customerId,
            type: 'card',
          },
          { timeout: env.STRIPE_HTTP_TIMEOUT_MS, maxNetworkRetries: 0 },
        );
        return page.data;
      },
    }),
  );
}

/** The id of an expandable Stripe payment method reference, or `null` when it is not set. */
function paymentMethodIdOf(
  reference: string | Stripe.PaymentMethod | null | undefined,
): string | null {
  return (typeof reference === 'string' ? reference : reference?.id) ?? null;
}

/**
 * The id of the card Stripe charges at the next renewal, in Stripe's own order: the live
 * subscription's `default_payment_method`, else the customer's invoice default. `null` when neither
 * is set.
 *
 * @remarks
 * - **Algorithm:** one read — the subscription with its customer expanded, or the customer alone when
 *   the organization has no Stripe subscription.
 * - **Failure modes:** Stripe's errors propagate unwrapped through {@link outboundCall}.
 */
export async function retrieveStripeDefaultPaymentMethodId({
  customerId,
  subscriptionId,
  requestId,
}: {
  customerId: string;
  subscriptionId: string | null;
  requestId?: string | undefined;
}): Promise<string | null> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const subscription = subscriptionId
          ? await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] })
          : null;
        const subscriptionDefault = paymentMethodIdOf(subscription?.default_payment_method);
        if (subscriptionDefault) return subscriptionDefault;
        const customer = subscription?.customer ?? (await stripe.customers.retrieve(customerId));
        if (typeof customer === 'string' || customer.deleted) return null;
        return paymentMethodIdOf(customer.invoice_settings?.default_payment_method);
      },
    }),
  );
}

/**
 * Retrieves one payment method by its Stripe id (`pm_…`) — the card routes' ownership check
 *. Answers `null` when Stripe has no such payment method.
 *
 * @remarks
 * - **Failure modes:** Stripe's `resource_missing` answers `null` (the caller's `404`); every other
 *   Stripe error propagates unwrapped through {@link outboundCall}.
 */
export async function retrieveStripePaymentMethod({
  paymentMethodId,
  requestId,
}: {
  paymentMethodId: string;
  requestId?: string | undefined;
}): Promise<Stripe.PaymentMethod | null> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        try {
          return await stripe.paymentMethods.retrieve(paymentMethodId);
        } catch (error) {
          if (isStripeResourceMissing(error)) return null;
          throw error;
        }
      },
    }),
  );
}

/**
 * Detaches a payment method from its customer — removing a card. Stripe clears the customer's default when the card was it.
 */
export async function detachStripePaymentMethod({
  paymentMethodId,
  options,
}: {
  paymentMethodId: string;
  options?: { requestId?: string; idempotencyKey?: string } | undefined;
}): Promise<Stripe.PaymentMethod> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        return stripe.paymentMethods.detach(
          paymentMethodId,
          {},
          options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
      },
    }),
  );
}

/**
 * Makes a card the default — the customer's `invoice_settings.default_payment_method` and, when the
 * organization has a live Stripe subscription, its `default_payment_method`.
 *
 * @remarks
 * - **Side effects:** one or two Stripe updates; each carries its own suffix of `idempotencyKey`, so
 *   a retried request repeats neither. Setting the card that is already the default is harmless.
 */
export async function setStripeCustomerDefaultPaymentMethod(options: {
  customerId: string;
  subscriptionId: string | null;
  paymentMethodId: string;
  idempotencyKey?: string | undefined;
  requestId?: string | undefined;
}): Promise<void> {
  await outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const keyed = (suffix: string) =>
          suffixedIdempotencyKey({ idempotencyKey: options.idempotencyKey, suffix });
        await stripe.customers.update(
          options.customerId,
          { invoice_settings: { default_payment_method: options.paymentMethodId } },
          keyed('customer-default'),
        );
        if (options.subscriptionId) {
          await stripe.subscriptions.update(
            options.subscriptionId,
            { default_payment_method: options.paymentMethodId },
            keyed('subscription-default'),
          );
        }
      },
    }),
  );
}

/**
 * Creates a SetupIntent so the frontend can collect a card and attach it to the customer.
 */
export async function createStripeSetupIntent({
  customerId,
  options,
}: {
  customerId: string;
  options?: { requestId?: string; idempotencyKey?: string } | undefined;
}): Promise<string | null> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId: options?.requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const intent = await stripe.setupIntents.create(
          {
            customer: customerId,
            // Stripe API 2026-09-30.endive removed `payment_method_types` from SetupIntent
            // create; `allowed_payment_method_types` restricts the intent to cards instead.
            allowed_payment_method_types: ['card'],
            usage: 'off_session',
          },
          options?.idempotencyKey ? { idempotencyKey: options.idempotencyKey } : undefined,
        );
        return intent.client_secret ?? null;
      },
    }),
  );
}

// ── First payment of an unpaid subscription ───────────────────

/**
 * Where a new subscription's first payment stands at Stripe: `unpaid` (still `incomplete`),
 * `payment_received` (its bill is paid, or it is already on) or `ended` (`canceled` or
 * `incomplete_expired` — it can never be paid).
 */
export type StripeFirstPaymentState = 'unpaid' | 'payment_received' | 'ended';

/** A subscription's {@link StripeFirstPaymentState} and the bill behind it. */
export type StripeFirstPayment = {
  state: StripeFirstPaymentState;
  /** The latest invoice, `null` when Stripe has none. */
  invoice: { id: string; status: Stripe.Invoice.Status | null } | null;
  /** The first bill was voided: nobody paid, whatever status the subscription shows. */
  isFirstBillVoid: boolean;
  /** The secret Stripe.js confirms the payment with; `null` unless the bill can still be paid. */
  clientSecret: string | null;
};

const ENDED_STRIPE_SUBSCRIPTION_STATUSES: ReadonlySet<string> = new Set([
  'canceled',
  'incomplete_expired',
]);

/**
 * Reads where an incomplete subscription's first payment stands.
 *
 * @remarks
 * - **Algorithm:** one `subscriptions.retrieve` expanding `latest_invoice.confirmation_secret` (the
 *   invoice comes with it). An ended subscription is `ended` whatever its bill says; a void bill
 *   took no money, so it is `unpaid` whatever the status; then a paid bill, or any status but
 *   `incomplete`, is `payment_received`; the rest is `unpaid`.
 * - **Failure modes:** Stripe's errors propagate unwrapped through {@link outboundCall}.
 * - **Side effects:** none — a read, bounded by `STRIPE_SHORT_CALL_TIMEOUT_MS`.
 */
export async function retrieveStripeSubscriptionFirstPayment({
  subscriptionId,
  requestId,
}: {
  subscriptionId: string;
  requestId?: string | undefined;
}): Promise<StripeFirstPayment> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () => {
        const stripe = getStripeClient();
        const subscription = await stripe.subscriptions.retrieve(
          subscriptionId,
          { expand: ['latest_invoice.confirmation_secret'] },
          shortStripeCall(),
        );
        const latestInvoice = subscription.latest_invoice;
        const invoice = latestInvoice && typeof latestInvoice !== 'string' ? latestInvoice : null;
        const state = firstPaymentStateOf({ subscription, invoice });
        return {
          state,
          invoice: invoice && { id: invoice.id, status: invoice.status },
          isFirstBillVoid: isFirstBillVoid(invoice),
          // Stripe API 2026-05-27.dahlia removed `Invoice.payment_intent`; the
          // `default_incomplete` PaymentIntent's client_secret is now exposed via
          // the expandable `confirmation_secret` field.
          clientSecret:
            state === 'unpaid' && invoice?.status !== 'void'
              ? (invoice?.confirmation_secret?.client_secret ?? null)
              : null,
        };
      },
    }),
  );
}

/**
 * Whether the bill is a subscription's first one and was voided: nobody paid, whatever status the
 * subscription shows. A later bill voided by hand says nothing about the first, which was paid.
 */
function isFirstBillVoid(invoice: Stripe.Invoice | null): boolean {
  return invoice?.status === 'void' && invoice.billing_reason === 'subscription_create';
}

function firstPaymentStateOf({
  subscription,
  invoice,
}: {
  subscription: Stripe.Subscription;
  invoice: Stripe.Invoice | null;
}): StripeFirstPaymentState {
  if (ENDED_STRIPE_SUBSCRIPTION_STATUSES.has(subscription.status)) return 'ended';
  if (isFirstBillVoid(invoice)) return 'unpaid';
  return invoice?.status === 'paid' || subscription.status !== 'incomplete'
    ? 'payment_received'
    : 'unpaid';
}

/**
 * Voids a Stripe invoice, so it can never be paid.
 *
 * @remarks
 * - **Algorithm:** one `invoices.voidInvoice`. Stripe voids only an `open` or `uncollectible`
 *   invoice, so a bill that got paid refuses: that refusal is the gate that keeps a paid plan.
 * - **Failure modes:** Stripe's errors propagate unwrapped through {@link outboundCall}; one on a
 *   paid or already void invoice is a `StripeInvalidRequestError`.
 * - **Side effects:** closes the invoice and its PaymentIntent. Voiding the first invoice of an
 *   `incomplete` subscription turns it `incomplete_expired`; a `past_due` one turns `active`
 *   (https://docs.stripe.com/billing/invoices/subscription).
 * - **Notes:** takes no idempotency key on purpose. A key would make Stripe repeat its first answer
 *   for 24 hours, an outage or a refusal included, while the invoice moved on; the invoice's own
 *   status already makes a second void harmless.
 */
export async function voidStripeInvoice({
  invoiceId,
  requestId,
}: {
  invoiceId: string;
  requestId?: string | undefined;
}): Promise<Stripe.Invoice> {
  return outboundCall(
    buildOutboundCallOptions({
      name: 'stripe',
      requestId,
      enforceAbortTimeout: false,
      rethrowIf: (error) => error instanceof Stripe.errors.StripeError,
      operation: async () =>
        getStripeClient().invoices.voidInvoice(invoiceId, undefined, shortStripeCall()),
    }),
  );
}

// ── Webhook verification ──────────────────────────────────────

/**
 * Verifies the `Stripe-Signature` header against the raw body and returns the parsed
 * `Stripe.Event`. Throws when the secret is missing or no configured secret matches.
 *
 * @remarks
 * **Tolerance:** 150 seconds (half of Stripe's 300 s default) to halve the replay window;
 * legitimate deliveries from Stripe arrive within seconds of signing.
 *
 * **Key rotation (sec-new-B3):** `STRIPE_WEBHOOK_SECRET` may be a comma-separated list of
 * `whsec_`-prefixed secrets (e.g. `whsec_old,whsec_new`). Each segment is trimmed; empty
 * segments from trailing commas are ignored. Secrets are tried in order and the first that
 * verifies is returned. This enables zero-downtime key rotation: add the new secret to the
 * list in the Stripe Dashboard, then remove the old one once it is no longer in use. If no
 * secret matches, the last `StripeSignatureVerificationError` is re-thrown so callers can
 * distinguish "bad signature" from "missing config".
 */
export function constructStripeWebhookEvent({
  body,
  signature,
}: {
  body: string | Buffer;
  signature: string;
}): Stripe.Event {
  const stripe = getStripeClient();
  const webhookSecret = env.STRIPE_WEBHOOK_SECRET;
  if (!webhookSecret) {
    throw new Error('STRIPE_WEBHOOK_SECRET is not configured');
  }
  // sec-new-B3: split on comma so operators can list old + new secret during a
  // rolling key rotation without dropping in-flight deliveries.
  const secrets = webhookSecret
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  let lastError: unknown;
  for (const secret of secrets) {
    try {
      return stripe.webhooks.constructEvent(
        body,
        signature,
        secret,
        env.STRIPE_WEBHOOK_TOLERANCE_SECONDS,
      );
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
