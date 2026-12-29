import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  UnprocessableEntityError,
} from '@/shared/errors/index.js';
import { randomUUID } from 'node:crypto';

import { isPostgresUniqueViolation } from '@/shared/utils/infrastructure/postgres-error.util.js';
import { env } from '@/shared/config/env.config.js';
import { STRIPE_SHORT_CALL_TIMEOUT_MS } from '@/infrastructure/payment/stripe-timeouts.constants.js';
import {
  RedisLockUnavailableError,
  withRedisLock,
} from '@/infrastructure/cache/redis-lock.util.js';
import { addMonths } from './subscription-period.util.js';
import { INACTIVE_SUBSCRIPTION_STATUSES } from './subscription.repository.js';
import {
  ACTIVE_PLAN_ACCESS,
  CARD_REQUIRED_SUBSCRIPTION_STATUSES,
  PAYMENT_RETRY_SUBSCRIPTION_STATUSES,
  PLAN_ACCESS_STATE,
} from './subscription.constants.js';
import {
  UNPAID_ENTITLEMENT_STATUSES,
  requiresFreeSeatCeiling,
  resolvePlanAccess,
} from './subscription-entitlement.util.js';

/**
 * Per-organization lock TTL (seconds) around subscription create (audit-#B4). Covers the
 * usual create, not Stripe at its slowest: a lapse only lets a second create start, which the
 * one-live-subscription index then refuses (its Stripe subscription is cancelled). A crashed holder
 * auto-releases at this TTL.
 */
const SUBSCRIPTION_CREATE_LOCK_TTL_SECONDS = 20;
/** The short Stripe calls of an unpaid plan's replacement: three reads around the void and the cancel, and the read before. */
const REPLACEMENT_SHORT_CALLS = 6;
/** Attempts of a short call: one, and one more when Stripe closed the connection. */
const SHORT_CALL_ATTEMPTS = 2;
/**
 * Attempts of the full-length calls that can follow, each up to `STRIPE_HTTP_TIMEOUT_MS`: customer and
 * subscription create, three each; or, for a payment retry, two reads of two and a charge of three.
 */
const FULL_LENGTH_ATTEMPTS = 7;
/** Room (seconds) for the database work and the SDK's pauses between attempts. */
const LOCK_MARGIN_SECONDS = 30;

/**
 * Lock TTL (seconds) of a plan change, of the end of an unpaid plan and of a payment retry: more than
 * all their Stripe calls at their slowest (six minutes by default), so the lock never lapses under a
 * running one. It is released as soon as the work ends; only a crashed holder leaves it until then.
 */
function subscriptionChangeLockTtlSeconds(): number {
  const shortSeconds =
    REPLACEMENT_SHORT_CALLS * SHORT_CALL_ATTEMPTS * (STRIPE_SHORT_CALL_TIMEOUT_MS / 1000);
  const fullLengthSeconds = FULL_LENGTH_ATTEMPTS * Math.ceil(env.STRIPE_HTTP_TIMEOUT_MS / 1000);
  return shortSeconds + fullLengthSeconds + LOCK_MARGIN_SECONDS;
}
/**
 * Lock TTL (seconds) of a card change: the ownership read, the checks and the change are up to three
 * Stripe round trips, each bounded by `STRIPE_HTTP_TIMEOUT_MS` (30 s by default).
 */
const PAYMENT_METHOD_CHANGE_LOCK_TTL_SECONDS = 120;
/** Max time (ms) a concurrent create waits for the in-flight one to finish before returning a retryable 409. */
const SUBSCRIPTION_CREATE_LOCK_WAIT_MS = 10_000;

/**
 * Subscription statuses that are considered terminal (non-mutable).
 *
 * @remarks
 * `CANCELED` and `INCOMPLETE_EXPIRED` rows can no longer be modified via the
 * cancel / resume / changePlan operations. Attempting to do so would make a
 * spurious Stripe API call against an already-inactive subscription, which
 * produces a Stripe error, surfaces as 503 to the caller, and may confuse
 * downstream event reconciliation. Guard every mutating method with this set
 * before reaching the payment provider (sec-new-B1). Sourced from
 * {@link INACTIVE_SUBSCRIPTION_STATUSES} so the "mutable" and "occupies the
 * subscription slot" definitions stay in lockstep (audit-#1).
 */
const TERMINAL_STATUSES = new Set<string>(INACTIVE_SUBSCRIPTION_STATUSES);

import type { OrganizationService } from '@/domains/tenancy/sub-domains/organization/organization.service.js';
import { assertTeamOrganization } from '@/domains/tenancy/sub-domains/organization/organization-capability.js';
import {
  type PlanRecord,
  type PlanService,
  isPaidPlan,
  supportsPlanBillingCycle,
} from '@/domains/billing/sub-domains/plan/plan.service.js';
import type { PaymentProvider } from './payment-provider.port.js';
import type { SubscriptionRepository } from './subscription.repository.js';
import type {
  PaymentRetryOutcome,
  PaymentSetupOutput,
  PlanAccess,
  StripeSubscriptionOrderingState,
  SubscriptionPublicState,
  SubscriptionUpdateData,
} from './subscription.types.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { PAGINATION } from '@/shared/constants/pagination.constants.js';
import { BillingAccountSerializer } from './billing-account.serializer.js';
import { SubscriptionSerializer } from './subscription.serializer.js';
import { buildDomainEvent, eventBus, runEnqueueAfterCommit } from '@/core/events/event-bus.js';
import type { OrganizationResourceEventPayload } from '@/core/events/organization-resource-event.js';
import { SUBSCRIPTION_EVENT, type SubscriptionEventType } from './events/subscription.events.js';
import {
  createStripeSetupIntent,
  isStripeConfigured,
  listStripeInvoices,
  listStripePaymentMethods,
  retrieveStripeDefaultPaymentMethodId,
  retrieveStripePaymentMethod,
  retrieveStripeSubscriptionFirstPayment,
} from '@/infrastructure/payment/stripe.client.js';

/**
 * Cross-domain port for the tenancy seat counter (REQ-4): resolves how many seats an
 * organization currently consumes (ACTIVE + INVITED memberships).
 *
 * @remarks
 * - **Algorithm:** declared as a minimal structural interface rather than importing
 *   `MembershipService`, so billing can read the count without a hard import cycle
 *   (tenancy's membership service also depends on billing for the seat-limit check).
 * - **Failure modes:** the implementer runs inside the organization RLS context and throws on a
 *   missing organization.
 * - **Side effects:** none on this type — the implementer issues the COUNT query.
 * - **Notes:** satisfied structurally by `MembershipService.countActiveMembers`; wired in
 *   by the composition root.
 */
export type MembershipSeatUsagePort = {
  countActiveMembers(options: { organizationPublicId: string }): Promise<number>;
  /**
   * F2: suspends the most-recently-joined non-owner ACTIVE members until the org's active headcount
   * fits `ceiling`; returns how many were suspended. The owner is never suspended. Optional so the
   * worker composition root and minimal test harnesses can omit it (then downgrade auto-suspend is a
   * no-op). Implemented structurally by `MembershipService.suspendExcessActiveMembersToFitCeiling`.
   */
  suspendExcessActiveMembersToFitCeiling?(options: {
    organizationPublicId: string;
    ceiling: number;
  }): Promise<number>;
};

/** What {@link SubscriptionService.changePlan} read before it calls the payment provider. */
type PlanChangeContext = {
  organization: Awaited<ReturnType<OrganizationService['requireOrganizationByPublicId']>>;
  plan: PlanRecord;
  subscription: NonNullable<Awaited<ReturnType<SubscriptionRepository['findByPublicId']>>>;
  previousPlan: PlanRecord;
  /** The cycle the subscription ends up with. */
  billingCycle: 'monthly' | 'yearly';
  /** The Stripe subscription to replace, or `null` when it is not an unpaid one. */
  unpaidProviderSubscriptionId: string | null;
};

/** Repository row enriched with the REQ-4 seat counters before serialization. */
type SubscriptionRowWithSeatState = {
  plan_included_seats: number | null;
  status: string;
  current_period_end: Date;
};
import type { ChangePlanInput, CreateSubscriptionInput } from './subscription.dto.js';
import {
  validateCancelSubscription,
  validateChangePlan,
  validateCreateSubscription,
  validateListInvoicesQuery,
} from './subscription.validator.js';
import { omitUndefined } from '@/shared/utils/validation/omit-undefined.util.js';
import {
  PRINCIPAL_SCOPE,
  withAppDatabaseContext,
  type OrganizationPrincipalDatabaseScope,
} from '@/infrastructure/database/contexts/database-context.js';
import { enqueueSubscriptionSeatSyncBestEffort } from './queues/subscription-seat-sync.queue.js';

/**
 * Namespaces a client-supplied `X-Idempotency-Key` by organization (and operation) before it is
 * forwarded to Stripe (audit #3).
 *
 * @remarks
 * Stripe idempotency keys are scoped per Stripe *account* (the whole platform), not per tenant, so
 * forwarding a bare client header lets a key chosen by organization A collide with the same string from organization B
 * at Stripe — leaking A's cached object to B, or erroring B's request (`idempotency_error`) as a
 * chosen-key cross-tenant DoS. Prefixing with `op:org` keeps each tenant's key space disjoint.
 * Returns `undefined` when no client key was supplied (the caller passes nothing to Stripe).
 */
export function buildStripeIdempotencyKey({
  operation,
  organizationPublicId,
  clientKey,
}: {
  operation: string;
  organizationPublicId: string;
  clientKey: string | undefined;
}): string | undefined {
  return clientKey === undefined ? undefined : `${operation}:${organizationPublicId}:${clientKey}`;
}

/** The 422 for a plan with no price for the billing cycle — none offered, or none at Stripe. */
function planNotAvailableForBillingCycleError(): UnprocessableEntityError {
  return new UnprocessableEntityError('errors:planNotAvailableForBillingCycle').withReason(
    'plan_not_available_for_billing_cycle',
  );
}

// audit H2: a Stripe-backed subscription must NOT change to a plan that has no
// Stripe price id for its billing cycle. The Stripe price update in changePlan is
// gated on `providerPriceId`, but the local `plan_id` write is unconditional — so
// without this guard the local entitlement switches to the new tier while Stripe
// keeps billing the OLD price, and the watermark stamp blocks the reconciling
// `customer.subscription.updated` webhook (un-self-healing divergence). Only a
// genuinely local-only subscription (no `provider_subscription_id`) may change to
// a price-less plan. Extracted so changePlan stays within its complexity budget.
function assertProviderPriceForStripeBackedPlanChange({
  providerSubscriptionId,
  providerPriceId,
}: {
  providerSubscriptionId: string | null;
  providerPriceId: string | null | undefined;
}): void {
  if (providerSubscriptionId && !providerPriceId) {
    throw planNotAvailableForBillingCycleError();
  }
}

/**
 * With a payment provider configured, a subscription it does not know (made while the provider was
 * off: a seed, a support script) cannot move from a free plan to a paid one — nothing would ever
 * charge for it. The clinic subscribes to the paid plan instead.
 */
function assertPaidPlanIsSubscribedTo({
  isProviderConfigured,
  providerSubscriptionId,
  previousPlan,
  plan,
}: {
  isProviderConfigured: boolean;
  providerSubscriptionId: string | null;
  previousPlan: Parameters<typeof isPaidPlan>[0]['plan'];
  plan: Parameters<typeof isPaidPlan>[0]['plan'];
}): void {
  if (
    isProviderConfigured &&
    !providerSubscriptionId &&
    !isPaidPlan({ plan: previousPlan }) &&
    isPaidPlan({ plan })
  ) {
    throw new UnprocessableEntityError('errors:subscriptionRequiredForPaidPlan').withReason(
      'subscription_required',
    );
  }
}

/** Whether a customer-visible subscription field differs between two states. */
function subscriptionPublicStateChanged({
  before,
  after,
}: {
  before: SubscriptionPublicState;
  after: SubscriptionPublicState;
}): boolean {
  const time = (value: Date | string | null) => (value === null ? null : new Date(value).getTime());
  return (
    before.status !== after.status ||
    before.cancel_at_period_end !== after.cancel_at_period_end ||
    time(before.canceled_at) !== time(after.canceled_at) ||
    time(before.current_period_start) !== time(after.current_period_start) ||
    time(before.current_period_end) !== time(after.current_period_end) ||
    before.plan_id !== after.plan_id ||
    before.billing_cycle !== after.billing_cycle
  );
}

/** The `409` of an unpaid plan whose bill got paid meanwhile: it is kept as it is. */
function subscriptionPaymentReceivedError(): ConflictError {
  return new ConflictError('errors:subscriptionPaymentReceived').withReason(
    'subscription_payment_received',
  );
}

/** A row's stored billing cycle as the API and the price lookup name it. */
function billingCycleOf(subscription: { billing_cycle: string }): 'monthly' | 'yearly' {
  return subscription.billing_cycle === 'YEARLY' ? 'yearly' : 'monthly';
}

/** The `409 no_open_invoice` of a payment retry with no invoice to pay. */
function noOpenInvoiceError(): ConflictError {
  return new ConflictError('errors:noOpenInvoice').withReason('no_open_invoice');
}

/**
 * Coordinates plan lookups, payment-provider calls, and subscription updates
 * for a single organization.
 *
 * @remarks
 * - **Algorithm:** Each public method runs the database portion inside
 *   {@link withAppDatabaseContext} so Postgres sees the organization GUC for
 *   RLS, then performs the Stripe API call (create / change-plan / cancel /
 *   resume) outside that context, then re-opens an organization context to
 *   write back the resulting row. Webhook-triggered methods
 *   (`syncFromStripeProviderSubscription`, `markCanceledByStripeProviderSubscriptionId`)
 *   accept a repository override so the webhook worker can pass its own
 *   worker-scoped handle.
 * - **Failure modes:** Throws {@link NotFoundError} when the organization,
 *   plan, or subscription cannot be loaded. The mutating operations (`create` /
 *   `changePlan` / `cancel` / `resume`) first reject a PERSONAL organization with
 *   422 via `assertTeamOrganization({ organization, capability: 'BILLING' })` — billing is a
 *   team-only action (a PERSONAL organization cannot manage billing). On `create`, throws
 *   {@link ConflictError} (`errors:subscriptionAlreadyExists`) when the
 *   organization already has a non-terminal subscription (checked before the
 *   Stripe call) or when a concurrent create loses the partial-unique-index
 *   race (Postgres `unique_violation`, `23505`). The payment provider is
 *   **fail-closed**: a Stripe failure on `create` / `cancel` / `resume` /
 *   `changePlan` surfaces as `ServiceUnavailableError` from the provider, which
 *   runs *before* any local write, so no local subscription row is created or
 *   mutated when the provider call fails — the Stripe webhook stays the
 *   reconciliation source of truth. If persistence fails *after* the Stripe
 *   create succeeded, the provider is rolled back via `compensateFailedCreate`.
 *   On `changePlan`, a successful provider price update followed by a local
 *   write failure triggers `compensatePlanChange` back to the previous price.
 * - **Side effects:** External Stripe API calls (create / update / cancel /
 *   resume / compensations) and writes to `billing.subscriptions`.
 * - **Notes:** Stripe network calls MUST stay outside the database context to
 *   avoid blocking a Postgres connection on remote I/O. Idempotency for
 *   `create` is forwarded to Stripe via `idempotencyKey` (the
 *   `X-Idempotency-Key` HTTP header).
 */
export class SubscriptionService {
  constructor(
    private readonly organizationService: OrganizationService,
    private readonly planService: PlanService,
    private readonly repository: SubscriptionRepository,
    private readonly paymentProvider: PaymentProvider,
    // REQ-4: resolves seats_used (ACTIVE + INVITED memberships). Optional so the worker
    // composition root and minimal test harnesses can omit it; when unset, seats_used
    // reports 0 (the read paths still return a coherent shape). The HTTP container always wires it.
    private readonly membershipSeatUsage?: MembershipSeatUsagePort,
  ) {}

  /**
   * Computes `seats_total` / `seats_used` for a subscription row (REQ-4).
   *
   * @remarks
   * - **Algorithm:** unpaid (INCOMPLETE / PAUSED) subscriptions and expired dunning grace use the
   *   Free ceiling, matching membership enforcement. Other rows use the plan's included seats
   *   (null = unlimited) — never `subscriptions.seats`, which is only the quantity billed in Stripe
   *   and follows the member count; `seats_used` is the ACTIVE + INVITED membership count from the injected
   *   {@link MembershipSeatUsagePort}.
   * - **Failure modes:** when the membership port is not wired, `seats_used` defaults to 0 (and a
   *   warning is logged) so the response shape stays stable for minimal/worker harnesses.
   * - **Side effects:** one cross-domain membership COUNT (under the organization RLS context) per call.
   * - **Notes:** the count is resolved ONCE per request and reused across every row (a list of an
   *   org's subscriptions all share the same organization seat usage).
   */
  private async decorateWithSeatCounts<TRow extends SubscriptionRowWithSeatState>({
    organization_public_id,
    rows,
  }: {
    organization_public_id: string;
    rows: TRow[];
  }): Promise<(TRow & { seats_total: number | null; seats_used: number })[]> {
    let seatsUsed = 0;
    if (this.membershipSeatUsage) {
      seatsUsed = await this.membershipSeatUsage.countActiveMembers({
        organizationPublicId: organization_public_id,
      });
    } else {
      logger.warn(
        { organizationPublicId: organization_public_id },
        'subscription.seats_used.membership_port_unwired',
      );
    }
    // Reuse each decision: grace may expire while the Free catalog lookup is pending.
    // One clock read for every row (`Date.now()`, which the seat suites pin).
    const now = new Date(Date.now());
    const freeSeatRequired = rows.map((row) => requiresFreeSeatCeiling({ seatState: row, now }));
    const freeSeatCeiling = freeSeatRequired.some(Boolean)
      ? await this.planService.getFreePlanSeatCeiling()
      : null;
    return rows.map((row, index) => ({
      ...row,
      seats_total: freeSeatRequired[index] ? freeSeatCeiling : row.plan_included_seats,
      seats_used: seatsUsed,
    }));
  }

  /**
   * Emits a subscription resource event with the subscription's public JSON.
   *
   * @remarks
   * - **Algorithm:** re-reads the row with its plan joined (the Stripe sync paths return the bare
   *   row), adds the seat counts ({@link decorateWithSeatCounts}) and serializes it exactly as the
   *   API does ({@link SubscriptionSerializer}).
   * - **Failure modes:** a read failure propagates into the caller's transaction; a row that is no
   *   longer readable emits nothing. Handler failures are swallowed by the bus.
   * - **Side effects:** the notify handler records PENDING webhook delivery attempts.
   * - **Notes:** call it inside the write's organization database context — the HTTP paths and the
   *   Stripe webhook dispatch both do — so the fan-out joins its transaction. Public so the Stripe
   *   webhook service emits through it with its worker-scoped repository.
   */
  async emitSubscriptionEvent(options: {
    type: SubscriptionEventType;
    /** Omitted on the Stripe webhook paths: the organization named by the current context. */
    organizationPublicId?: string;
    subscription: { public_id: string; organization_id: number };
    repositoryOverride?: SubscriptionRepository;
    /**
     * The row's customer-visible state before a Stripe sync; when given and unchanged, nothing is
     * emitted — the same-second reconciliation re-applies a change the HTTP mutation already announced.
     */
    previous?: SubscriptionPublicState | null;
    /**
     * Fail the caller when a handler fails (`emitStrict`) instead of logging and moving on. The
     * Stripe webhook dispatch sets it: its job then retries the whole event, while a swallowed failure
     * would lose the event for good (the watermark makes a re-run emit nothing).
     */
    propagateFailure?: boolean;
  }): Promise<void> {
    const repository = options.repositoryOverride ?? this.repository;
    const organizationPublicId =
      options.organizationPublicId ??
      (await repository.findOrganizationFromCurrentContext())?.public_id;
    if (organizationPublicId === undefined) return;
    const row = await repository.findByPublicId(
      options.subscription.public_id,
      options.subscription.organization_id,
    );
    if (!row) return;
    if (
      options.previous &&
      !subscriptionPublicStateChanged({ before: options.previous, after: row })
    )
      return;
    const [decorated] = await this.decorateWithSeatCounts({
      organization_public_id: organizationPublicId,
      rows: [row],
    });
    const event = buildDomainEvent<OrganizationResourceEventPayload>({
      type: options.type,
      payload: {
        organization_public_id: organizationPublicId,
        data: SubscriptionSerializer.one(decorated!),
      },
    });
    await (options.propagateFailure ? eventBus.emitStrict(event) : eventBus.emit(event));
  }

  /** The customer-visible state of a Stripe-backed row before a sync (see {@link emitSubscriptionEvent}). */
  async findStripeSubscriptionPublicState(options: {
    providerSubscriptionId: string;
    repositoryOverride?: SubscriptionRepository;
  }): Promise<SubscriptionPublicState | null> {
    const repository = options.repositoryOverride ?? this.repository;
    return repository.findPublicStateByProviderSubscriptionId(options.providerSubscriptionId);
  }

  /**
   * Reads the org's active seat allowance under a row lock (REQ-4 seat enforcement).
   *
   * @remarks
   * - **Algorithm:** delegates to {@link SubscriptionRepository.findActiveSeatStateByOrganizationForUpdate},
   *   which takes `FOR UPDATE` on the active subscription row, then resolves the ceiling:
   *   active entitlement → plan `included_seats` (never `subscriptions.seats`, the billed quantity
   *   seat sync keeps equal to the member count); **no active subscription** (F3), an **unpaid
   *   INCOMPLETE / PAUSED subscription**, or a **dunning subscription past its grace window** (F4)
   *   → the Free-tier ceiling
   *   ({@link PlanService.getFreePlanSeatCeiling}). `null` still means "no ceiling to enforce"
   *   (unlimited plan, or no plan catalog configured).
   * - **Failure modes:** none beyond the underlying queries; the caller MUST already hold an
   *   organization DB context + transaction so the lock spans the subsequent membership insert.
   * - **Side effects:** acquires a `FOR UPDATE` row lock (released at the caller's COMMIT) when an
   *   active subscription exists. The Free-tier path has no subscription row to lock; the caller
   *   ({@link MembershipService} add-member) takes a per-organization advisory lock up front so the
   *   count+insert is serialized on the free path too (audit-#M1) — the seat cap no longer depends
   *   on the free ceiling happening to be 1. See `docs/reference/architecture/production-audit-decisions.md`.
   * - **Notes:** this is the cross-domain entry point tenancy's `MembershipService` calls to
   *   enforce the seat limit on add-member; it returns only the numeric ceiling, never the row.
   */
  async reserveSeatCeilingForMemberAdd(organization_id: number): Promise<number | null> {
    const seatState =
      await this.repository.findActiveSeatStateByOrganizationForUpdate(organization_id);
    if (requiresFreeSeatCeiling({ seatState, now: new Date(Date.now()) })) {
      return this.planService.getFreePlanSeatCeiling();
    }
    return seatState?.plan_included_seats ?? null;
  }

  /**
   * A clinic's plan access (owner decision D3, 2026-10-17): `active`, `grace` (unpaid, its grace
   * still running) or `read_only` (unpaid, its grace over).
   *
   * @remarks
   * - **Algorithm:** with `BILLING_READ_ONLY_ENFORCED` off, `active` at once — no query. On, one
   *   indexed read of the organization and its current subscription
   *   ({@link SubscriptionRepository.findPlanAccessSubject}) decided by `resolvePlanAccess`: a paid
   *   entitlement keeps it `active`; otherwise the grace runs 14 days from a lapsed paid
   *   subscription's `current_period_end` (`BILLING_DUNNING_GRACE_DAYS`) or, for a clinic that never
   *   paid, from its `created_at` (`NEW_ORGANIZATION_TRIAL_DAYS`). PERSONAL organizations are always
   *   `active`.
   * - **Failure modes:** a query failure propagates; an organization that does not exist reads
   *   `active` (the route's own checks answer for it).
   * - **Side effects:** none — read-only.
   * - **Notes:** `organizationPublicId` is one the caller has already proved — the signed `org`
   *   claim (the app write guard, `GET /auth/me/context`) or a switch's verified target — read under
   *   that organization's context, which a surrounding context for the same organization lends its
   *   transaction (me/context adds none). Read by `GET /auth/me/context` and the organization
   *   switches (`active_organization.plan_access`) and by {@link assertOrganizationWritable}.
   */
  async getPlanAccess({
    organizationPublicId,
  }: {
    organizationPublicId: string;
  }): Promise<PlanAccess> {
    if (!env.BILLING_READ_ONLY_ENFORCED) return ACTIVE_PLAN_ACCESS;
    const subject = await withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ organizationPublicId }),
      callback: () => this.repository.findPlanAccessSubject(organizationPublicId),
    });
    return resolvePlanAccess({ subject, now: new Date(Date.now()) });
  }

  /**
   * Refuses a write from a read-only clinic: 403 with `error.reason` `organization_read_only`.
   *
   * @remarks
   * - **Algorithm:** {@link getPlanAccess}; throws only for `read_only` — `active` and `grace` pass.
   * - **Failure modes:** `ForbiddenError` (`errors:organizationReadOnly`, reason
   *   `organization_read_only`); a query failure propagates.
   * - **Side effects:** none.
   * - **Notes:** the app domain runs it as a `preHandler` on every POST / PUT / PATCH / DELETE
   *   under `/api/v1/app/` (`app-plan-access.ts`). Billing, auth, user, tenancy and upload stay open,
   *   so a read-only clinic can still pay, sign in, manage its team and export its data.
   */
  async assertOrganizationWritable({
    organizationPublicId,
  }: {
    organizationPublicId: string;
  }): Promise<void> {
    const access = await this.getPlanAccess({ organizationPublicId });
    if (access.state === PLAN_ACCESS_STATE.READ_ONLY) {
      throw new ForbiddenError('errors:organizationReadOnly').withReason('organization_read_only');
    }
  }

  /**
   * Best-effort enqueue of a Stripe seat-quantity reconciliation for an organization (REQ-4).
   *
   * @remarks
   * - **Algorithm:** fire-and-forget enqueue onto the seat-sync queue. Each enqueue is a distinct
   *   durable job; the worker re-reads the authoritative member count and pushes it to Stripe.
   * - **Failure modes:** swallows enqueue errors (logged) — a Redis blip must never fail the
   *   member-management or change-plan request that triggered it.
   * - **Side effects:** writes one job to the seat-sync queue.
   * - **Notes:** the cross-domain entry point tenancy's `MembershipService` calls after a member
   *   add/remove commits, and `changePlan` calls after a successful plan change.
   */
  enqueueSeatQuantitySync({
    organization_public_id,
    idempotencyKey,
  }: {
    organization_public_id: string;
    idempotencyKey?: string | undefined;
  }): void {
    // audit #1: stamp a STABLE idempotency token so every RETRY of the same job reuses it — the
    // Stripe quantity update is then deduped at Stripe instead of re-issued (which, with
    // proration/usage billing, would post duplicate proration line items). The member add/remove hot
    // path passes no key and gets an organization-scoped random token (a fresh one per enqueue avoids a stale
    // idempotent replay on an N→M→N seat oscillation).
    // sec-review: when the caller DOES supply a client key (`changePlan`), namespace it by organization before
    // it reaches Stripe as `${token}:qty:${n}` — otherwise two organizations reusing the same client-key string
    // with the same resulting seat count collide on ONE Stripe idempotency key across different
    // subscriptions (Stripe 400 param-mismatch → retries exhaust → seats never sync).
    const seatSyncToken =
      buildStripeIdempotencyKey({
        operation: 'sub-seat-sync',
        organizationPublicId: organization_public_id,
        clientKey: idempotencyKey,
      }) ?? `seat-sync:${organization_public_id}:${randomUUID()}`;
    enqueueSubscriptionSeatSyncBestEffort(
      omitUndefined({
        organizationPublicId: organization_public_id,
        idempotencyKey: seatSyncToken,
      }),
    );
  }

  /**
   * Reconciles the Stripe subscription quantity to the org's current member count (REQ-4).
   *
   * @remarks
   * - **Algorithm:** phase 1 (organization DB context) reads the active subscription; the Stripe quantity
   *   update then runs OUTSIDE any DB context (no checkout held across the round trip — mirrors the
   *   HTTP create/cancel/change-plan phasing); phase 2 (organization DB context) persists `subscriptions.seats`
   *   so reads reflect the synced quantity immediately (the `customer.subscription.updated` webhook
   *   also confirms it). Seat usage (ACTIVE + INVITED) comes from the injected membership port.
   * - **Failure modes:** a Stripe outage throws `ServiceUnavailableError` from the provider so the
   *   caller (BullMQ worker) retries; no active subscription / no member-port is a no-op, and so is an
   *   organization that no longer exists (deleted between the membership change and the job — a
   *   permanent condition, so retrying and dead-lettering it would only raise alerts). Local-only
   *   subscriptions (no `provider_subscription_id`) skip the Stripe call but still persist `seats`.
   * - **Side effects:** at most one Stripe update + one local `subscriptions.seats` write.
   * - **Notes:** safe to call from the seat-sync worker directly (it manages its own contexts, like
   *   `cancelActiveForOrganizationOffboarding`); never holds a checkout across the Stripe call.
   */
  async syncSeatQuantityForOrganization({
    organization_public_id,
    idempotencyKey,
  }: {
    organization_public_id: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!this.membershipSeatUsage) {
      logger.warn(
        { organizationPublicId: organization_public_id },
        'subscription.seat_sync.membership_port_unwired',
      );
      return;
    }
    const phaseOne = await withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ organizationPublicId: organization_public_id }),
      callback: async () => {
        try {
          const organization =
            await this.organizationService.requireOrganizationByPublicId(organization_public_id);
          const subscription = await this.repository.findActiveByOrganization(organization.id);
          return { organization, subscription };
        } catch (error) {
          if (error instanceof NotFoundError) return null;
          throw error;
        }
      },
    });
    if (!phaseOne) {
      logger.info(
        { organizationPublicId: organization_public_id },
        'subscription.seat_sync.organization_gone',
      );
      return;
    }
    const { organization, subscription } = phaseOne;
    if (!subscription) return;

    const seatsUsed = await this.membershipSeatUsage.countActiveMembers({
      organizationPublicId: organization_public_id,
    });
    // Stripe requires quantity >= 1; never push 0 (which Stripe rejects) — clamp to 1 so a transient
    // empty-membership read cannot fail the sync.
    const quantity = Math.max(1, seatsUsed);

    // audit #1: scope the Stripe idempotency key by the resolved quantity. The base token is stable
    // across a job's retries (so a retried update with the SAME quantity is deduped at Stripe — no
    // duplicate proration); appending the quantity means a retry that recomputes a DIFFERENT desired
    // quantity becomes a distinct operation instead of a Stripe param-mismatch error. Undefined only
    // on a non-queue direct call (the enqueue path always stamps a token).
    const quantityUpdateIdempotencyKey =
      idempotencyKey !== undefined ? `${idempotencyKey}:qty:${quantity}` : undefined;

    // Stripe network call — OUTSIDE any database context.
    if (subscription.provider_subscription_id) {
      await this.paymentProvider.updateSubscriptionQuantity({
        providerSubscriptionId: subscription.provider_subscription_id,
        quantity,
        idempotencyKey: quantityUpdateIdempotencyKey,
      });
    }

    await withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ organizationPublicId: organization_public_id }),
      callback: async () =>
        this.repository.update(subscription.public_id, organization.id, {
          seats: quantity,
        }),
    });
  }

  async syncFromStripeProviderSubscription({
    provider_subscription_id,
    data,
    stripe_event_created_at,
    repositoryOverride,
    reconciliation,
  }: {
    provider_subscription_id: string;
    data: SubscriptionUpdateData;
    stripe_event_created_at: Date;
    repositoryOverride?: SubscriptionRepository | undefined;
    reconciliation?: StripeSubscriptionOrderingState | undefined;
  }) {
    const repository = repositoryOverride ?? this.repository;
    return repository.syncFromStripeProviderSubscription(
      provider_subscription_id,
      data,
      stripe_event_created_at,
      ...(reconciliation ? [reconciliation] : []),
    );
  }

  async markCanceledByStripeProviderSubscriptionId({
    provider_subscription_id,
    stripe_event_created_at,
    repositoryOverride,
  }: {
    provider_subscription_id: string;
    stripe_event_created_at: Date;
    repositoryOverride?: SubscriptionRepository | undefined;
  }) {
    const repository = repositoryOverride ?? this.repository;
    return repository.markCanceledByProviderSubscriptionId(
      provider_subscription_id,
      stripe_event_created_at,
    );
  }

  /**
   * sec-B finding #5: existence check on a Stripe-side subscription id, used by the
   * webhook service to distinguish stale-event (no-op) from race-condition (retry)
   * when the sync UPDATE returns null. Routed through the service so tests inject
   * the worker-scoped repository the same way they do for sync/cancel.
   */
  async existsByStripeProviderSubscriptionId({
    provider_subscription_id,
    repositoryOverride,
  }: {
    provider_subscription_id: string;
    repositoryOverride?: SubscriptionRepository | undefined;
  }): Promise<boolean> {
    const repository = repositoryOverride ?? this.repository;
    return repository.existsByProviderSubscriptionId(provider_subscription_id);
  }

  /**
   * Fallback INSERT path for `customer.subscription.created` webhook events
   * whose local row is still missing (sec-B9).
   *
   * @remarks
   * When the Stripe webhook arrives before the HTTP create path has committed
   * the local row (typical B2 race in busy production traffic), the regular
   * sync UPDATE matches 0 rows and the event quietly advances to `processed` —
   * the user's first billing cycle is then invisible to local entitlement.
   * This method resolves the active organization context (`organizationPublicId`
   * is set by the webhook tenancy resolver before the dispatch) and inserts
   * the row with the worker-scoped repository. Returns `null` on a missing
   * organization (catalog drift; should already be caught by the tenancy
   * resolver but defensive here) so the caller can log + advance the ledger
   * rather than throw a non-retryable error.
   */
  async createFromStripeWebhookEvent(input: {
    providerSubscriptionId: string;
    providerCustomerId: string | null;
    planId: number;
    status: string;
    cancelAtPeriodEnd: boolean;
    canceledAt: Date | null;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    billingCycle: string;
    stripeEventCreatedAt: Date;
    repositoryOverride: SubscriptionRepository;
  }) {
    const organization = await input.repositoryOverride.findOrganizationFromCurrentContext();
    if (organization === null) {
      return null;
    }
    // SubscriptionCreateData does not carry cancel_at_period_end / canceled_at
    // — the subsequent customer.subscription.updated event (Stripe always
    // emits one shortly after .created) will sync those columns through the
    // regular UPDATE path. For a brand-new subscription they are essentially
    // always (false, null) anyway.
    return input.repositoryOverride.createUnlessProviderSubscriptionExists({
      organization_id: organization.id,
      plan_id: input.planId,
      billing_cycle: input.billingCycle,
      status: input.status,
      current_period_start: input.currentPeriodStart,
      current_period_end: input.currentPeriodEnd,
      provider: 'stripe',
      provider_subscription_id: input.providerSubscriptionId,
      ...(input.providerCustomerId !== null
        ? { provider_customer_id: input.providerCustomerId }
        : {}),
      last_stripe_event_created_at: input.stripeEventCreatedAt,
    });
  }

  /**
   * Insert a terminal CANCELED tombstone row for a Stripe
   * `customer.subscription.deleted` event whose local subscription row never
   * existed (audit-#1).
   *
   * @remarks
   * - **Algorithm:** resolves the internal organization id from the active
   *   webhook RLS context (set by the tenancy resolver before dispatch), then
   *   inserts a `CANCELED` row keyed by `provider_subscription_id` with the
   *   deletion event's `created` timestamp stamped on `last_stripe_event_created_at`.
   *   The partial unique index `idx_subscriptions_provider_subscription_id_unique`
   *   plus the terminal-status guard in {@link syncFromStripeProviderSubscription}
   *   then make any later out-of-order `.created` / `.updated` for the same id a
   *   no-op, closing the resurrection gap.
   * - **Failure modes:** returns `null` when the organization cannot be resolved
   *   (defensive — the tenancy resolver already throws earlier) so the caller can
   *   fall back to a retryable error instead of silently advancing the ledger, and
   *   when a concurrent insert already wrote the row for this
   *   `provider_subscription_id` (the caller treats that row as the winner).
   * - **Side effects:** one INSERT into `billing.subscriptions`.
   */
  async insertCanceledTombstoneFromStripeWebhookEvent(input: {
    providerSubscriptionId: string;
    providerCustomerId: string | null;
    planId: number;
    billingCycle: string;
    currentPeriodStart: Date;
    currentPeriodEnd: Date;
    canceledAt: Date;
    stripeEventCreatedAt: Date;
    repositoryOverride: SubscriptionRepository;
  }) {
    const organization = await input.repositoryOverride.findOrganizationFromCurrentContext();
    if (organization === null) {
      return null;
    }
    return input.repositoryOverride.createUnlessProviderSubscriptionExists({
      organization_id: organization.id,
      plan_id: input.planId,
      billing_cycle: input.billingCycle,
      status: 'CANCELED',
      canceled_at: input.canceledAt,
      cancel_at_period_end: false,
      current_period_start: input.currentPeriodStart,
      current_period_end: input.currentPeriodEnd,
      provider: 'stripe',
      provider_subscription_id: input.providerSubscriptionId,
      ...(input.providerCustomerId !== null
        ? { provider_customer_id: input.providerCustomerId }
        : {}),
      last_stripe_event_created_at: input.stripeEventCreatedAt,
    });
  }

  async list(scope: OrganizationPrincipalDatabaseScope) {
    const organization_public_id = scope.organizationPublicId;
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        const rows = await this.repository.listByOrganization(organization.id);
        // REQ-4: enrich each row with seats_total / seats_used (cross-domain membership count).
        return this.decorateWithSeatCounts({ organization_public_id, rows });
      },
    });
  }

  async get({
    scope,
    subscription_public_id,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
  }) {
    const organization_public_id = scope.organizationPublicId;
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        const subscription = await this.repository.findByPublicId(
          subscription_public_id,
          organization.id,
        );
        if (!subscription) throw new NotFoundError('Subscription');
        // REQ-4: attach seats_total / seats_used to the single subscription.
        const [decorated] = await this.decorateWithSeatCounts({
          organization_public_id,
          rows: [subscription],
        });
        return decorated!;
      },
    });
  }

  /**
   * Returns the Stripe PaymentIntent `client_secret` for an INCOMPLETE subscription so the
   * frontend can confirm the first payment, or `payment_received` once Stripe has it. Stripe network
   * I/O runs outside RLS context. Writes nothing: the status turns with Stripe's event.
   */
  async getPaymentSetup({
    scope,
    subscription_public_id,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
  }): Promise<PaymentSetupOutput> {
    const organization_public_id = scope.organizationPublicId;
    const providerSubscriptionId = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        const subscription = await this.repository.findByPublicId(
          subscription_public_id,
          organization.id,
        );
        if (!subscription) throw new NotFoundError('Subscription');
        if (subscription.status !== 'INCOMPLETE') {
          return null;
        }
        return subscription.provider_subscription_id ?? null;
      },
    });

    if (!(providerSubscriptionId && isStripeConfigured())) {
      return { client_secret: null, payment_received: false };
    }

    const payment = await retrieveStripeSubscriptionFirstPayment({
      subscriptionId: providerSubscriptionId,
    });
    return {
      client_secret: payment.clientSecret,
      payment_received: payment.state === 'payment_received',
    };
  }

  async create({
    scope,
    body,
    created_by_user_public_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    body: unknown;
    created_by_user_public_id: string | undefined;
    idempotencyKey?: string | undefined;
  }) {
    const parsed = validateCreateSubscription(body);
    return this.withCreateLock({
      organizationPublicId: scope.organizationPublicId,
      ttlSeconds: SUBSCRIPTION_CREATE_LOCK_TTL_SECONDS,
      fn: () =>
        this.createHoldingLock({ scope, parsed, created_by_user_public_id, idempotencyKey }),
    });
  }

  /**
   * Runs `fn` as the organization's only subscription creation (audit-#B4).
   *
   * @remarks
   * B4: serialize concurrent creates for one organization across the pre-check → Stripe create →
   * insert window so two requests with distinct idempotency keys cannot each mint a Stripe
   * subscription (the loser was previously compensated via cancel). The partial unique index +
   * compensating cancel in {@link createHoldingLock} remain the durable correctness backstop if the
   * lock ever lapses. Taken alone by a create, and inside the change lock by the replacement of an
   * unpaid plan — never the other way round, so the two locks cannot deadlock.
   */
  private async withCreateLock<T>(options: {
    organizationPublicId: string;
    ttlSeconds: number;
    fn: () => Promise<T>;
  }): Promise<T> {
    try {
      return await withRedisLock({
        options: {
          key: `billing:subscription:create:${options.organizationPublicId}`,
          ttlSeconds: options.ttlSeconds,
          waitTimeoutMs: SUBSCRIPTION_CREATE_LOCK_WAIT_MS,
        },
        fn: options.fn,
      });
    } catch (error) {
      if (error instanceof RedisLockUnavailableError) {
        // A concurrent create for this organization held the lock past our wait — return a retryable 409
        // instead of minting a second Stripe subscription. By the time the wait elapses the winner
        // has usually committed, so a retry gets a clean `subscriptionAlreadyExists`.
        throw new ConflictError('errors:subscriptionCreateInProgress').withReason(
          'subscription_create_in_progress',
        );
      }
      throw error;
    }
  }

  /** The creation itself: the checks, the Stripe subscription and its row. Needs {@link withCreateLock}. */
  private async createHoldingLock({
    scope,
    parsed,
    created_by_user_public_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    parsed: CreateSubscriptionInput;
    created_by_user_public_id: string | undefined;
    idempotencyKey?: string | undefined;
  }) {
    const organization_public_id = scope.organizationPublicId;
    const { organization, plan, createdByUserInternalId } = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        // Personal organizations cannot manage billing (assertTeamOrganization → 422).
        // Reject before the Stripe call so a personal organization gets 422, not a churned provider call.
        assertTeamOrganization({ organization, capability: 'BILLING' });
        // Reject before the Stripe call when a non-terminal subscription already
        // exists, so a duplicate request never churns the payment provider.
        const existingActive = await this.repository.findActiveByOrganization(organization.id);
        if (existingActive) {
          throw new ConflictError('errors:subscriptionAlreadyExists');
        }
        const plan = await this.planService.requireActivePlanByPublicId(parsed.plan_id);
        if (!supportsPlanBillingCycle({ plan, billingCycle: parsed.billing_cycle })) {
          throw planNotAvailableForBillingCycleError();
        }
        const createdByUserInternalId =
          await this.organizationService.resolveUserInternalIdByPublicId(created_by_user_public_id);
        return { organization, plan, createdByUserInternalId };
      },
    });
    // A configured provider cannot bill a cycle without a price: same 422 as changePlan,
    // raised before any Stripe call.
    if (
      this.paymentProvider.isConfigured() &&
      !this.paymentProvider.getProviderPriceId({ plan, billingCycle: parsed.billing_cycle })
    ) {
      throw planNotAvailableForBillingCycleError();
    }

    const now = new Date();
    // addMonths clamps month-end dates (Jan 31 + 1mo → Feb 28/29, not Mar 3) instead of the raw
    // Date.setMonth overflow. For Stripe-backed subs the webhook overwrites this with the
    // authoritative period end; for local-only subs this is the persisted value.
    const periodEnd = addMonths({
      base: now,
      months: parsed.billing_cycle === 'yearly' ? 12 : 1,
    });

    // Bill every seat from the first invoice: the members the organization already has (Stripe
    // requires at least 1). A member who joins in between is reconciled by the seat sync after.
    const seatsUsed = this.membershipSeatUsage
      ? await this.membershipSeatUsage.countActiveMembers({
          organizationPublicId: organization_public_id,
        })
      : 1;

    // Stripe network call — outside any database context.
    const paymentResult = await this.paymentProvider.createSubscription(
      omitUndefined({
        organization,
        plan,
        billingCycle: parsed.billing_cycle,
        quantity: Math.max(1, seatsUsed),
        // audit #3: namespace the client key by organization before it reaches Stripe's global key space.
        idempotencyKey: buildStripeIdempotencyKey({
          operation: 'sub-create',
          organizationPublicId: organization_public_id,
          clientKey: idempotencyKey,
        }),
      }),
    );

    let created: Awaited<ReturnType<SubscriptionRepository['create']>>;
    try {
      created = await withAppDatabaseContext({
        scope,
        callback: async () => {
          const row = await this.repository.create(
            omitUndefined({
              organization_id: organization.id,
              plan_id: plan.id,
              billing_cycle: parsed.billing_cycle.toUpperCase() as 'MONTHLY' | 'YEARLY',
              // Stripe's create response is authoritative: zero-price or already-paid
              // subscriptions may be ACTIVE despite default_incomplete. Preserve unpaid
              // INCOMPLETE and genuine TRIALING, without relying on an older creation
              // event to reconcile a row whose watermark already supersedes that event.
              // Disabled-provider subscriptions retain the repository's local default.
              status: paymentResult.initialStatus,
              current_period_start: now,
              current_period_end: periodEnd,
              created_by_user_id: createdByUserInternalId ?? undefined,
              provider: paymentResult.providerSubscriptionId ? 'stripe' : undefined,
              provider_subscription_id: paymentResult.providerSubscriptionId,
              provider_customer_id: paymentResult.providerCustomerId,
              // sec-B2: stamp the watermark when Stripe accepted the subscription so a
              // late-arriving `customer.subscription.created` event (whose `created`
              // timestamp predates this moment) is filtered by the monotonic guard and
              // cannot regress the row to a stale earlier state. Unset when Stripe is
              // not configured (no webhook to reconcile, no watermark needed).
              last_stripe_event_created_at: paymentResult.providerSubscriptionId
                ? new Date()
                : undefined,
            }),
          );
          await this.emitSubscriptionEvent({
            type: SUBSCRIPTION_EVENT.CREATED,
            organizationPublicId: organization_public_id,
            subscription: row,
          });
          return row;
        },
      });
    } catch (error) {
      // The row for this Stripe subscription may already be there: the webhook fallback inserted
      // it from `customer.subscription.created` first. It is live — never cancel it. Such a row
      // breaks two unique indexes at once (this subscription, and one live row per organization)
      // and Postgres names either, so the row decides, not the constraint.
      const { providerSubscriptionId } = paymentResult;
      if (providerSubscriptionId && isPostgresUniqueViolation(error)) {
        const existing = await withAppDatabaseContext({
          scope,
          callback: () => this.repository.findByProviderSubscriptionId(providerSubscriptionId),
        });
        if (existing)
          return this.completeCreatedSubscription({ organization_public_id, created: existing });
      }
      // Only a failed write is compensated (the local row was not created): a failure after the
      // commit must never cancel a subscription the organization now has.
      if (paymentResult.providerSubscriptionId) {
        await this.paymentProvider.compensateFailedCreate(paymentResult.providerSubscriptionId);
      }
      // A concurrent create that lost the race to the partial unique index
      // surfaces as a 409 instead of a 500 (the Stripe sub is already rolled back above).
      if (isPostgresUniqueViolation(error)) {
        throw new ConflictError('errors:subscriptionAlreadyExists');
      }
      throw error;
    }
    return this.completeCreatedSubscription({ organization_public_id, created, idempotencyKey });
  }

  /**
   * After a subscription is created: reconcile its Stripe quantity to the members who joined since
   * the count passed at creation (out-of-band, best-effort), and shape the response. REQ-4: a fresh
   * subscription has no Stripe-synced `seats` yet, so seats_total falls back to the plan's
   * included_seats; seats_used reflects current memberships.
   */
  private async completeCreatedSubscription({
    organization_public_id,
    created,
    idempotencyKey,
  }: {
    organization_public_id: string;
    created: Awaited<ReturnType<SubscriptionRepository['create']>>;
    idempotencyKey?: string | undefined;
  }) {
    this.enqueueSeatQuantitySync({ organization_public_id, idempotencyKey });
    const [decorated] = await this.decorateWithSeatCounts({
      organization_public_id,
      rows: [created],
    });
    return decorated!;
  }

  /**
   * F2: brings the org's active headcount within the new plan's seat allowance by auto-suspending
   * the most-recently-joined non-owner members (the owner is never suspended), AFTER the plan change
   * has committed.
   *
   * @remarks
   * - **Algorithm:** delegates to the tenancy seat port's `suspendExcessActiveMembersToFitCeiling`,
   *   which suspends `activeCount - ceiling` non-owner ACTIVE members ordered by `joined_at DESC`.
   * - **Failure modes:** **best-effort** — a suspend failure is logged but never rethrown, because
   *   the plan change is already committed; throwing here would trip the Stripe-compensation catch
   *   and roll back the *price* while leaving the local plan changed (divergence). The add-member
   *   ceiling check still blocks further growth until the organization is back within its allowance.
   * - **Side effects:** flips excess memberships to `SUSPENDED`. No-op when the new plan grants
   *   unlimited seats (`included_seats === null`) or the port is unwired (worker/test harnesses).
   * - **Notes:** suspended members re-consume a seat on reactivation and are re-checked against the
   *   ceiling (the F1 guard), so they can be restored after an upgrade.
   */
  private async suspendExcessMembersForDowngrade({
    organizationPublicId,
    newPlan,
  }: {
    organizationPublicId: string;
    newPlan: { included_seats: number | null };
  }): Promise<void> {
    await this.suspendExcessMembersToCeiling({
      organizationPublicId,
      ceiling: newPlan.included_seats,
      logEvent: 'billing.changePlan.members_suspended',
    });
  }

  /**
   * Suspends the most recently joined non-owner ACTIVE members until the organization fits
   * `ceiling` (the tenancy seat port). Best-effort — logged, never thrown: the change that lowered
   * the ceiling is already committed. No-op for an unlimited ceiling or an unwired port.
   */
  private async suspendExcessMembersToCeiling(options: {
    organizationPublicId: string;
    ceiling: number | null;
    logEvent: string;
  }): Promise<void> {
    const { organizationPublicId, ceiling } = options;
    if (ceiling === null || !this.membershipSeatUsage?.suspendExcessActiveMembersToFitCeiling) {
      return;
    }
    try {
      const suspended = await this.membershipSeatUsage.suspendExcessActiveMembersToFitCeiling({
        organizationPublicId,
        ceiling,
      });
      if (suspended > 0) {
        logger.info({ organizationPublicId, ceiling, suspended }, options.logEvent);
      }
    } catch (error) {
      logger.error({ organizationPublicId, ceiling, error }, 'billing.suspend_excess_failed');
    }
  }

  /**
   * After a Stripe event leaves a subscription without its paid entitlement (cancelled, expired,
   * paused, never paid), logs the loss once the event's unit of work commits. Nobody is
   * suspended: a clinic that stops paying keeps its whole team (owner decision, 2026-10-17).
   *
   * @remarks
   * - **Algorithm:** returns at once for a status that keeps the entitlement; otherwise resolves
   *   the organization from the event's context and logs `billing.entitlement_lost` after commit,
   *   so a rolled-back event never reports a loss.
   * - **Failure modes:** none of its own; an organization that is gone is a no-op.
   * - **Side effects:** one warning log line. Only an owner's own plan downgrade still suspends
   *   members ({@link changePlan}).
   */
  async logEntitlementLossAfterCommit(options: {
    status: string;
    repositoryOverride: SubscriptionRepository;
  }): Promise<void> {
    if (
      !(TERMINAL_STATUSES.has(options.status) || UNPAID_ENTITLEMENT_STATUSES.has(options.status))
    ) {
      return;
    }
    const organization = await options.repositoryOverride.findOrganizationFromCurrentContext();
    if (!organization) return;
    const organizationPublicId = organization.public_id;
    await runEnqueueAfterCommit(async () => {
      logger.warn({ organizationPublicId, status: options.status }, 'billing.entitlement_lost');
    });
  }

  /**
   * Changes the plan of a subscription; one that is not paid yet is replaced by a new one.
   *
   * @remarks
   * - **Algorithm:** one at a time per subscription ({@link withSubscriptionChangeLock}), on the row
   *   read inside the lock. An `INCOMPLETE` Stripe-backed row goes to
   *   {@link replaceUnpaidSubscription}, with `billing_cycle` or the cycle it has; every other one
   *   moves its Stripe price, then its row, and keeps its cycle.
   * - **Failure modes:** `404` / `422` for the lookups and a plan without a price for the cycle;
   *   `422 billing_cycle_fixed` for another cycle on a subscription that is not unpaid;
   *   `409 subscription_payment_received`, also with `only_if_unpaid` on one that is paid by now;
   *   `409 subscription_change_in_progress` on contention.
   * - **Side effects:** Stripe calls, the row, a subscription event, a seat sync.
   */
  async changePlan({
    scope,
    subscription_public_id,
    body,
    changed_by_user_public_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
    body: unknown;
    changed_by_user_public_id?: string | undefined;
    idempotencyKey?: string | undefined;
  }) {
    const parsed = validateChangePlan(body);
    // Two concurrent plan changes would both call Stripe and both write the plan from the same
    // snapshot — Stripe and the row could then disagree, and a failing one compensates Stripe back
    // to the price the OTHER request replaced. One at a time per subscription.
    return this.withSubscriptionChangeLock({
      subscription_public_id,
      fn: async () => {
        const context = await this.loadPlanChange({ scope, subscription_public_id, parsed });
        const { unpaidProviderSubscriptionId } = context;
        return unpaidProviderSubscriptionId === null
          ? this.changePaidPlan({ scope, context, idempotencyKey })
          : this.replaceUnpaidSubscription({
              scope,
              context,
              unpaidProviderSubscriptionId,
              parsed,
              created_by_user_public_id: changed_by_user_public_id,
              idempotencyKey,
            });
      },
    });
  }

  /** Runs a plan change, or the end of an unpaid plan, alone for its subscription — else a retryable `409`. */
  private async withSubscriptionChangeLock<T>({
    subscription_public_id,
    fn,
  }: {
    subscription_public_id: string;
    fn: () => Promise<T>;
  }): Promise<T> {
    try {
      return await withRedisLock({
        options: {
          key: `billing:subscription:change-plan:${subscription_public_id}`,
          ttlSeconds: subscriptionChangeLockTtlSeconds(),
          waitTimeoutMs: SUBSCRIPTION_CREATE_LOCK_WAIT_MS,
        },
        fn,
      });
    } catch (error) {
      if (error instanceof RedisLockUnavailableError) {
        throw new ConflictError('errors:subscriptionChangeInProgress').withReason(
          'subscription_change_in_progress',
        );
      }
      throw error;
    }
  }

  /** The rows a plan change works on, with every check that needs no payment provider call. */
  private async loadPlanChange({
    scope,
    subscription_public_id,
    parsed,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
    parsed: ChangePlanInput;
  }) {
    const isProviderConfigured = this.paymentProvider.isConfigured();
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          scope.organizationPublicId,
        );
        // Personal organizations cannot manage billing — reject before the subscription
        // lookup so a personal organization gets 422 (capability unavailable), not 404.
        assertTeamOrganization({ organization, capability: 'BILLING' });
        const plan = await this.planService.requireActivePlanByPublicId(parsed.plan_id);
        const subscription = await this.repository.findByPublicId(
          subscription_public_id,
          organization.id,
        );
        if (!subscription) throw new NotFoundError('Subscription');
        const isTerminal = TERMINAL_STATUSES.has(subscription.status);
        // The click was meant for an unpaid plan; Stripe's event turned it on just before.
        if (parsed.only_if_unpaid && !isTerminal && subscription.status !== 'INCOMPLETE') {
          throw subscriptionPaymentReceivedError();
        }
        // Unpaid at the provider: there is no price to move there, only a bill to replace.
        const unpaidProviderSubscriptionId =
          subscription.status === 'INCOMPLETE' && isProviderConfigured
            ? subscription.provider_subscription_id
            : null;
        const currentCycle = billingCycleOf(subscription);
        const billingCycle = parsed.billing_cycle ?? currentCycle;
        if (!isTerminal && unpaidProviderSubscriptionId === null && billingCycle !== currentCycle) {
          throw new UnprocessableEntityError('errors:billingCycleFixed').withReason(
            'billing_cycle_fixed',
          );
        }
        // sec-new-B1: terminal subscriptions cannot have their plan changed
        if (
          !supportsPlanBillingCycle({
            plan,
            billingCycle: isTerminal ? currentCycle : billingCycle,
          })
        ) {
          throw planNotAvailableForBillingCycleError();
        }
        if (isTerminal) throw new UnprocessableEntityError('errors:subscriptionNotMutable');
        const previousPlan = await this.planService.requirePlanRecordByInternalId(
          subscription.plan_id,
        );
        return {
          organization,
          plan,
          subscription,
          previousPlan,
          billingCycle,
          unpaidProviderSubscriptionId,
        };
      },
    });
  }

  /**
   * Replaces a subscription that is not paid yet: its bill is closed, it ends, and a new one starts
   * with the picked plan and cycle.
   *
   * @remarks
   * - **Algorithm:** check the target's price first, so a plan that cannot be billed ends nothing.
   *   The plan and cycle it already has, with a bill that can still be paid, answer the subscription
   *   as it is — a new bill for the same thing would only break an open payment form. Otherwise take
   *   the organization's creation lock (a busy one refuses before anything ended), end the old one
   *   ({@link endUnpaidSubscription}) and create the new one as any other.
   * - **Failure modes:** `409 subscription_payment_received` — nothing changed. A failure before the
   *   old one ended leaves it, and the same change can be sent again. When the creation fails after
   *   it ended, the organization has no plan: a new `create` works, and this id answers
   *   `422` (not mutable).
   * - **Side effects:** the Stripe void, cancel and create, both rows, a cancelled and a created event.
   */
  private async replaceUnpaidSubscription({
    scope,
    context,
    unpaidProviderSubscriptionId,
    parsed,
    created_by_user_public_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    context: PlanChangeContext;
    unpaidProviderSubscriptionId: string;
    parsed: ChangePlanInput;
    created_by_user_public_id: string | undefined;
    idempotencyKey?: string | undefined;
  }) {
    const { organization, plan, subscription, billingCycle } = context;
    assertProviderPriceForStripeBackedPlanChange({
      providerSubscriptionId: unpaidProviderSubscriptionId,
      providerPriceId: this.paymentProvider.getProviderPriceId({ plan, billingCycle }),
    });
    const isSamePick =
      plan.id === subscription.plan_id && billingCycle === billingCycleOf(subscription);
    if (
      isSamePick &&
      (await this.paymentProvider.isAwaitingFirstPayment({
        providerSubscriptionId: unpaidProviderSubscriptionId,
      }))
    ) {
      const [decorated] = await this.decorateWithSeatCounts({
        organization_public_id: scope.organizationPublicId,
        rows: [subscription],
      });
      return decorated!;
    }
    return this.withCreateLock({
      organizationPublicId: scope.organizationPublicId,
      ttlSeconds: subscriptionChangeLockTtlSeconds(),
      fn: async () => {
        await this.endUnpaidSubscription({ scope, organizationId: organization.id, subscription });
        return this.createHoldingLock({
          scope,
          parsed: { plan_id: parsed.plan_id, billing_cycle: billingCycle },
          created_by_user_public_id,
          idempotencyKey,
        });
      },
    });
  }

  /**
   * Ends a subscription that is not paid yet, at the provider and here, and answers its row.
   *
   * @remarks
   * - **Algorithm:** the provider closes the bill, then the subscription; the row turns `CANCELED`.
   *   A row Stripe's own event ended first is answered as it is — that event was announced already.
   * - **Failure modes:** `409 subscription_payment_received` when the bill got paid: nothing is
   *   written. Repeating after a crash between the two finds it ended at the provider and goes on.
   * - **Side effects:** Stripe calls, one row, one `subscription.cancelled` event.
   */
  private async endUnpaidSubscription({
    scope,
    organizationId,
    subscription,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    organizationId: number;
    subscription: { public_id: string; provider_subscription_id: string | null };
  }) {
    // Stripe network calls — outside any database context.
    if (subscription.provider_subscription_id) {
      const outcome = await this.paymentProvider.endUnpaidSubscription({
        providerSubscriptionId: subscription.provider_subscription_id,
      });
      if (outcome === 'payment_received') throw subscriptionPaymentReceivedError();
    }
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const canceled = await this.repository.update(subscription.public_id, organizationId, {
          status: 'CANCELED',
          canceled_at: new Date(),
          last_stripe_event_created_at: new Date(),
        });
        if (canceled) {
          await this.emitSubscriptionEvent({
            type: SUBSCRIPTION_EVENT.CANCELLED,
            organizationPublicId: scope.organizationPublicId,
            subscription: canceled,
          });
          return canceled;
        }
        const row = await this.repository.findByPublicId(subscription.public_id, organizationId);
        if (!row) throw new NotFoundError('Subscription');
        return row;
      },
    });
  }

  /** Moves the plan of a subscription that is not waiting for its first payment; its cycle stays. */
  private async changePaidPlan({
    scope,
    context: { organization, plan, subscription, previousPlan },
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    context: PlanChangeContext;
    idempotencyKey?: string | undefined;
  }) {
    const organization_public_id = scope.organizationPublicId;
    const subscription_public_id = subscription.public_id;
    assertPaidPlanIsSubscribedTo({
      isProviderConfigured: this.paymentProvider.isConfigured(),
      providerSubscriptionId: subscription.provider_subscription_id,
      previousPlan,
      plan,
    });

    const providerPriceId = this.paymentProvider.getProviderPriceId({
      plan,
      billingCycle: billingCycleOf(subscription),
    });
    let providerPlanUpdated = false;

    // audit H2: fail closed before any local write when a Stripe-backed subscription
    // would change to a plan with no Stripe price for its cycle (extracted to keep
    // changePlan's cognitive complexity within budget).
    assertProviderPriceForStripeBackedPlanChange({
      providerSubscriptionId: subscription.provider_subscription_id,
      providerPriceId,
    });

    // Stripe network call — outside any database context. Fail-closed: a provider
    // failure throws ServiceUnavailableError here (before any local write), so the
    // local plan never silently diverges from Stripe. Local-only subscriptions
    // (no provider_subscription_id or no mapped price) skip the call and proceed.
    if (subscription.provider_subscription_id && providerPriceId) {
      await this.paymentProvider.updateSubscriptionPrice({
        providerSubscriptionId: subscription.provider_subscription_id,
        providerPriceId,
        idempotencyKey: buildStripeIdempotencyKey({
          operation: 'sub-change-plan',
          organizationPublicId: organization_public_id,
          clientKey: idempotencyKey,
        }),
      });
      providerPlanUpdated = true;
    }
    let updated: Awaited<ReturnType<SubscriptionRepository['update']>>;
    try {
      updated = await withAppDatabaseContext({
        scope,
        callback: async () => {
          const row = await this.repository.update(subscription_public_id, organization.id, {
            // The billing period is Stripe's (synced by the webhook): a plan change does not move it,
            // and writing back this request's snapshot could rewind a renewal synced meanwhile.
            plan_id: plan.id,
            // sec-B3: stamp the watermark so a stale `customer.subscription.updated` event
            // delivered after this HTTP mutation cannot regress the plan back to its prior
            // price (the webhook guard accepts an event only when its `created` > watermark).
            last_stripe_event_created_at: new Date(),
          });
          if (row) {
            await this.emitSubscriptionEvent({
              type: SUBSCRIPTION_EVENT.UPDATED,
              organizationPublicId: organization_public_id,
              subscription: row,
            });
          }
          return row;
        },
      });
      if (!updated) throw new NotFoundError('Subscription');
    } catch (error) {
      if (providerPlanUpdated && subscription.provider_subscription_id) {
        const previousProviderPriceId = this.paymentProvider.getProviderPriceId({
          plan: previousPlan,
          billingCycle: billingCycleOf(subscription),
        });
        if (previousProviderPriceId) {
          await this.paymentProvider.compensatePlanChange({
            providerSubscriptionId: subscription.provider_subscription_id,
            previousProviderPriceId,
          });
        }
      }
      throw error;
    }
    // Outside the try: a failure from here on must never move Stripe back, the row is committed.
    // F2: the plan change is now committed, so the new ceiling is in effect. Auto-suspend the
    // most-recently-joined non-owner members down to the new allowance (best-effort; never rolls
    // back the committed plan change). Runs before the Stripe quantity sync so it reconciles to the
    // post-suspension headcount.
    await this.suspendExcessMembersForDowngrade({
      organizationPublicId: organization_public_id,
      newPlan: plan,
    });
    // REQ-4: a plan change can change the seat allowance and proration, so reconcile the
    // Stripe subscription quantity to the current member count out-of-band (never inline —
    // a Stripe outage must not fail the plan change). No-op for local-only subscriptions.
    this.enqueueSeatQuantitySync({ organization_public_id, idempotencyKey });
    const [decorated] = await this.decorateWithSeatCounts({
      organization_public_id,
      rows: [updated],
    });
    return decorated!;
  }

  async cancel({
    scope,
    subscription_public_id,
    body,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
    body?: unknown;
    idempotencyKey?: string | undefined;
  }) {
    const organization_public_id = scope.organizationPublicId;
    const onlyIfUnpaid = validateCancelSubscription(body)?.only_if_unpaid === true;
    const { organization, subscription } = await this.loadCancelableSubscription({
      scope,
      subscription_public_id,
    });

    // reaudit-#6: a never-activated INCOMPLETE subscription has no active period, so
    // `cancel_at_period_end` is a no-op and the row would keep occupying the org's single
    // subscription slot until a Stripe `incomplete_expired` webhook arrives — if that webhook
    // never lands, the organization is permanently locked out of re-subscribing. End it immediately
    // (at Stripe and locally) so the slot is freed now — unless its bill got paid.
    // `only_if_unpaid` takes the same way whatever was read: the row inside the lock decides.
    if (subscription.status === 'INCOMPLETE' || onlyIfUnpaid) {
      const ended = await this.withSubscriptionChangeLock({
        subscription_public_id,
        fn: async () => {
          // The row as it is now: a plan change or Stripe's event may have moved it while we waited.
          const current = await this.loadCancelableSubscription({ scope, subscription_public_id });
          if (current.subscription.status !== 'INCOMPLETE')
            throw subscriptionPaymentReceivedError();
          return this.endUnpaidSubscription({
            scope,
            organizationId: organization.id,
            subscription: current.subscription,
          });
        },
      });
      const [decoratedCanceled] = await this.decorateWithSeatCounts({
        organization_public_id,
        rows: [ended],
      });
      return decoratedCanceled!;
    }

    // Stripe network call — outside any database context.
    if (subscription.provider_subscription_id) {
      await this.paymentProvider.cancelSubscriptionAtPeriodEnd({
        providerSubscriptionId: subscription.provider_subscription_id,
        idempotencyKey: buildStripeIdempotencyKey({
          operation: 'sub-cancel',
          organizationPublicId: organization_public_id,
          clientKey: idempotencyKey,
        }),
      });
    }

    // Scheduling the cancellation is an update; `subscription.cancelled` fires when it ends.
    const updated = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const row = await this.repository.update(subscription_public_id, organization.id, {
          cancel_at_period_end: true,
          // sec-B3: stamp the watermark so a stale Stripe `updated` event arriving later
          // cannot regress `cancel_at_period_end` back to false and silently resume billing.
          last_stripe_event_created_at: new Date(),
        });
        if (row) {
          await this.emitSubscriptionEvent({
            type: SUBSCRIPTION_EVENT.UPDATED,
            organizationPublicId: organization_public_id,
            subscription: row,
          });
        }
        return row;
      },
    });
    if (!updated) throw new NotFoundError('Subscription');
    const [decorated] = await this.decorateWithSeatCounts({
      organization_public_id,
      rows: [updated],
    });
    return decorated!;
  }

  /** The subscription a cancel works on: `422` for a personal organization or an ended one, `404` when absent. */
  private async loadCancelableSubscription({
    scope,
    subscription_public_id,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
  }) {
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization = await this.organizationService.requireOrganizationByPublicId(
          scope.organizationPublicId,
        );
        // Personal organizations cannot manage billing — reject before the subscription
        // lookup so a personal organization gets 422 (capability unavailable), not 404.
        assertTeamOrganization({ organization, capability: 'BILLING' });
        const subscription = await this.repository.findByPublicId(
          subscription_public_id,
          organization.id,
        );
        if (!subscription) throw new NotFoundError('Subscription');
        // sec-new-B1: terminal subscriptions cannot be canceled (they are already non-billable)
        if (TERMINAL_STATUSES.has(subscription.status)) {
          throw new UnprocessableEntityError('errors:subscriptionNotMutable');
        }
        return { organization, subscription };
      },
    });
  }

  /**
   * Immediately cancels the organization's active subscription as part of organization offboarding
   * (route-audit-#2). Idempotent: a no-op when there is no active subscription.
   *
   * @remarks
   * - **Algorithm:** resolve the organization + its active subscription; if one exists, cancel it at Stripe
   *   NOW (not at period end — the organization is going away) and set the local row `CANCELED`.
   * - **Failure modes:** a Stripe outage throws `ServiceUnavailableError` (propagated), so the
   *   caller's organization delete aborts rather than soft-deleting an organization that keeps billing.
   * - **Side effects:** Stripe cancel + a local `subscriptions` update.
   * - **Notes:** deleting an organization previously left its subscription billing forever — no offboarding
   *   path touched billing. Re-running after a partial failure finds no active sub → no-op.
   */
  async cancelActiveForOrganizationOffboarding(organization_public_id: string): Promise<void> {
    const { organization, subscription } = await withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ organizationPublicId: organization_public_id }),
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        const subscription = await this.repository.findActiveByOrganization(organization.id);
        return { organization, subscription };
      },
    });
    if (!subscription) return;

    // Stripe network call — outside any database context.
    if (subscription.provider_subscription_id) {
      // audit L1: stamp a deterministic idempotency key so an organization-delete retry
      // re-issues the SAME cancel (Stripe dedups) instead of an un-keyed duplicate.
      // No client key exists on the offboarding path, so the provider subscription
      // id is the stable per-subscription discriminator.
      await this.paymentProvider.cancelSubscriptionImmediately({
        providerSubscriptionId: subscription.provider_subscription_id,
        idempotencyKey: buildStripeIdempotencyKey({
          operation: 'sub-cancel-offboarding',
          organizationPublicId: organization_public_id,
          clientKey: subscription.provider_subscription_id,
        }),
      });
    }
    await withAppDatabaseContext({
      scope: PRINCIPAL_SCOPE.VERIFIED({ organizationPublicId: organization_public_id }),
      callback: async () =>
        this.repository.update(subscription.public_id, organization.id, {
          status: 'CANCELED',
          canceled_at: new Date(),
          last_stripe_event_created_at: new Date(),
        }),
    });
  }

  async resume({
    scope,
    subscription_public_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
    idempotencyKey?: string | undefined;
  }) {
    const organization_public_id = scope.organizationPublicId;
    const { organization, subscription } = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        // Personal organizations cannot manage billing — reject before the subscription
        // lookup so a personal organization gets 422 (capability unavailable), not 404.
        assertTeamOrganization({ organization, capability: 'BILLING' });
        const subscription = await this.repository.findByPublicId(
          subscription_public_id,
          organization.id,
        );
        if (!subscription) throw new NotFoundError('Subscription');
        // sec-new-B1: terminal subscriptions cannot be resumed (already non-billable)
        if (TERMINAL_STATUSES.has(subscription.status)) {
          throw new UnprocessableEntityError('errors:subscriptionNotMutable');
        }
        // Nothing is scheduled to end while it is unpaid (its cancel ends it at once), and moving
        // the watermark here would drop the event of a payment made a moment before.
        if (subscription.status === 'INCOMPLETE') {
          throw new UnprocessableEntityError('errors:subscriptionNotPaidYet').withReason(
            'subscription_not_paid_yet',
          );
        }
        return { organization, subscription };
      },
    });

    // Stripe network call — outside any database context.
    if (subscription.provider_subscription_id) {
      await this.paymentProvider.resumeSubscription({
        providerSubscriptionId: subscription.provider_subscription_id,
        idempotencyKey: buildStripeIdempotencyKey({
          operation: 'sub-resume',
          organizationPublicId: organization_public_id,
          clientKey: idempotencyKey,
        }),
      });
    }

    const updated = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const row = await this.repository.update(subscription_public_id, organization.id, {
          cancel_at_period_end: false,
          // sec-B4: do NOT force-write `status: 'ACTIVE'`. The Stripe webhook is the source
          // of truth for status — the real value may be PAST_DUE (failed payment) or
          // INCOMPLETE (3DS pending), and forcing ACTIVE here grants a transient
          // entitlement window before the follow-up `customer.subscription.updated` event
          // reconciles. The local row now only flips the cancel toggle.
          //
          // sec-B3: stamp the watermark so a stale Stripe `updated` event arriving later
          // (e.g. delayed from the cancel that we are reversing) cannot re-set
          // `cancel_at_period_end` back to true.
          last_stripe_event_created_at: new Date(),
        });
        if (row) {
          await this.emitSubscriptionEvent({
            type: SUBSCRIPTION_EVENT.UPDATED,
            organizationPublicId: organization_public_id,
            subscription: row,
          });
        }
        return row;
      },
    });
    if (!updated) throw new NotFoundError('Subscription');
    const [decorated] = await this.decorateWithSeatCounts({
      organization_public_id,
      rows: [updated],
    });
    return decorated!;
  }

  /**
   * Retries a past-due subscription's failed payment — the latest invoice charged again with the
   * default card.
   *
   * @remarks
   * - **Algorithm:** inside the organization's context, reject a personal organization (422, before
   *   the lookup, as resume does), find the subscription (404) and require `PAST_DUE` or `UNPAID`
   *   (`PAYMENT_RETRY_SUBSCRIPTION_STATUSES`, else `409 subscription_not_past_due`); then, outside any
   *   database context, the payment provider reads the Stripe subscription's latest invoice and pays
   *   it, the client's `X-Idempotency-Key` forwarded as `invoice-pay:<organization>:<key>`. One at a
   *   time per subscription: the second of two people waits, reads the invoice paid and charges nothing.
   * - **Failure modes:** no Stripe subscription, or no invoice to pay (none, draft or void) →
   *   `409 no_open_invoice`; a record Stripe no longer has → `409 payment_provider_resource_missing`;
   *   Stripe down → `503`. A refused card, no card on file and a 3-D Secure request are outcomes
   *   (`failed`, `requires_action`), not errors. A
   *   charge that outlasts the wait → `409 payment_in_progress`.
   * - **Side effects:** a Stripe charge. Nothing is written locally: Stripe's next
   *   `customer.subscription.updated` moves the status through the webhook. The controller audits it.
   * - **Notes:** returns the subscription row too, for the controller's audit event.
   */
  async retryPayment({
    scope,
    subscription_public_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    subscription_public_id: string;
    idempotencyKey?: string | undefined;
  }) {
    const organization_public_id = scope.organizationPublicId;
    const subscription = await withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        // Personal organizations cannot manage billing — reject before the subscription
        // lookup so a personal organization gets 422 (capability unavailable), not 404.
        assertTeamOrganization({ organization, capability: 'BILLING' });
        const row = await this.repository.findByPublicId(subscription_public_id, organization.id);
        if (!row) throw new NotFoundError('Subscription');
        if (!PAYMENT_RETRY_SUBSCRIPTION_STATUSES.has(row.status)) {
          throw new ConflictError('errors:subscriptionNotPastDue').withReason(
            'subscription_not_past_due',
          );
        }
        return row;
      },
    });

    if (!subscription.provider_subscription_id) throw noOpenInvoiceError();
    const retry = {
      providerSubscriptionId: subscription.provider_subscription_id,
      idempotencyKey: buildStripeIdempotencyKey({
        operation: 'invoice-pay',
        organizationPublicId: organization_public_id,
        clientKey: idempotencyKey,
      }),
    };
    // Stripe network calls — outside any database context.
    const outcome = await this.withPaymentRetryLock({
      subscription_public_id,
      charge: () => this.paymentProvider.retryLatestInvoicePayment(retry),
    });
    if (!outcome) throw noOpenInvoiceError();
    return { subscription, outcome };
  }

  /** Runs one payment retry of a subscription at a time, its read of the invoice included. */
  private async withPaymentRetryLock({
    subscription_public_id,
    charge,
  }: {
    subscription_public_id: string;
    charge: () => Promise<PaymentRetryOutcome | null>;
  }): Promise<PaymentRetryOutcome | null> {
    try {
      return await withRedisLock({
        options: {
          key: `billing:subscription:retry-payment:${subscription_public_id}`,
          ttlSeconds: subscriptionChangeLockTtlSeconds(),
          waitTimeoutMs: SUBSCRIPTION_CREATE_LOCK_WAIT_MS,
        },
        fn: charge,
      });
    } catch (error) {
      if (error instanceof RedisLockUnavailableError) {
        throw new ConflictError('errors:resourceBusy').withReason('payment_in_progress');
      }
      throw error;
    }
  }

  /**
   * Lists Stripe invoices for the organization's billing customer, one cursor page at a time.
   *
   * @remarks
   * - **Algorithm:** validates the cursor query (`limit` ≤ 100, `after` = a Stripe invoice id),
   *   fetches one Stripe page via `starting_after` + `limit`, and returns the standard list envelope
   *   (`items`/`limit`/`has_more`/`next_cursor`). The next cursor is the last row's Stripe id when
   *   Stripe reports `has_more`; `total` is always `null` (Stripe exposes no count).
   * - **Notes:** returns an empty page when Stripe is not configured or the organization has no provider
   *   customer yet. Invoices live in Stripe, not our DB — this is a cursor passthrough, not a keyset
   *   query, so it does not use the DB list helpers.
   */
  async listInvoices({
    scope,
    query,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    query: unknown;
  }) {
    const parsed = validateListInvoicesQuery(query);
    // `limit` is optional in the DTO (kept optional in OpenAPI) — apply the shared default here.
    const limit = parsed.limit ?? PAGINATION.DEFAULT_LIMIT;
    const emptyPage = {
      items: [] as ReturnType<typeof BillingAccountSerializer.invoices>,
      total: null,
      limit,
      has_more: false,
      next_cursor: null as string | null,
    };
    const customerId = await this.resolveStripeCustomerId(scope);
    if (!(customerId && isStripeConfigured())) {
      return emptyPage;
    }
    const page = await listStripeInvoices({
      customerId,
      options: {
        limit,
        ...(parsed.after ? { startingAfter: parsed.after } : {}),
      },
    });
    const items = BillingAccountSerializer.invoices(page.data);
    const lastItem = items.at(-1);
    return {
      items,
      total: null,
      limit,
      has_more: page.has_more,
      next_cursor: page.has_more ? (lastItem?.id ?? null) : null,
    };
  }

  /**
   * Lists card payment methods on the organization's Stripe customer; `is_default` marks the one the
   * next renewal charges ({@link retrieveStripeDefaultPaymentMethodId}).
   */
  async listPaymentMethods(scope: OrganizationPrincipalDatabaseScope) {
    const { customerId, subscription } = await this.resolveBillingCustomer(scope);
    if (!(customerId && isStripeConfigured())) {
      return [];
    }
    const [methods, defaultId] = await Promise.all([
      listStripePaymentMethods({ customerId }),
      retrieveStripeDefaultPaymentMethodId({
        customerId,
        subscriptionId: subscription?.provider_subscription_id ?? null,
      }),
    ]);
    return BillingAccountSerializer.paymentMethods({
      rows: methods,
      default_payment_method_id: defaultId,
    });
  }

  /**
   * Creates a SetupIntent `client_secret` so the frontend can add a card in-app.
   */
  async createPaymentMethodSetup({
    scope,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    idempotencyKey?: string | undefined;
  }) {
    const organization_public_id = scope.organizationPublicId;
    const customerId = await this.resolveStripeCustomerId(scope);
    if (!customerId) {
      throw new UnprocessableEntityError('errors:billingAccountMissing').withReason(
        'billing_account_missing',
      );
    }
    if (!isStripeConfigured()) {
      return { client_secret: null as string | null };
    }
    const client_secret = await createStripeSetupIntent({
      customerId,
      options: omitUndefined({
        idempotencyKey: idempotencyKey
          ? buildStripeIdempotencyKey({
              operation: 'pm-setup',
              organizationPublicId: organization_public_id,
              clientKey: idempotencyKey,
            })
          : undefined,
      }),
    });
    return { client_secret };
  }

  /**
   * Removes a card from the organization's Stripe customer.
   *
   * @remarks
   * - **Algorithm:** reads the organization's live subscription row (team-only), closes that unit of
   *   work, then checks with Stripe that the card is the customer's; while a paid plan is on
   *   ({@link CARD_REQUIRED_SUBSCRIPTION_STATUSES} with a Stripe subscription) it refuses the last
   *   card and the one the plan is charged to — its removal would leave the next renewal with
   *   nothing to charge, whatever other cards are on file; then detaches it through the
   *   payment-provider port. Runs one at a time per organization, with the change of the default
   *   ({@link SubscriptionService.withCardLock}), so two removals cannot both pass the check.
   * - **Failure modes:** `422` on a personal organization; `404` when there is no customer, Stripe has
   *   no such card or it is another customer's (no existence leak); `409 default_card_in_use`; `409`
   *   `resourceBusy` while another card change runs; `503` when Stripe is down or its circuit is open.
   * - **Side effects:** one Stripe detach. No database write.
   * - **Notes:** answers the removed card's public shape so the controller can audit brand and last 4.
   */
  async deletePaymentMethod({
    scope,
    payment_method_id,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    payment_method_id: string;
  }) {
    return this.withCardLock({
      scope,
      change: async () => {
        const { context, card } = await this.requireOrganizationCard({ scope, payment_method_id });
        const subscription = context.subscription;
        if (
          subscription?.provider_subscription_id &&
          CARD_REQUIRED_SUBSCRIPTION_STATUSES.has(subscription.status)
        ) {
          const [cards, defaultId] = await Promise.all([
            listStripePaymentMethods({ customerId: context.customerId }),
            retrieveStripeDefaultPaymentMethodId({
              customerId: context.customerId,
              subscriptionId: subscription.provider_subscription_id,
            }),
          ]);
          const isLast = !cards.some((other) => other.id !== payment_method_id);
          if (isLast || defaultId === payment_method_id) {
            throw new ConflictError('errors:defaultCardInUse').withReason('default_card_in_use');
          }
        }
        await this.paymentProvider.detachPaymentMethod({ paymentMethodId: payment_method_id });
        return BillingAccountSerializer.paymentMethod({ row: card, is_default: false });
      },
    });
  }

  /**
   * Makes a card the default — the customer's and the live subscription's — and answers the card list.
   *
   * @remarks
   * - **Algorithm:** the ownership check of {@link SubscriptionService.deletePaymentMethod}, then one
   *   provider call that sets the customer's `invoice_settings.default_payment_method` and, when the
   *   row has a Stripe subscription, its `default_payment_method`; then lists the cards with this one
   *   marked default.
   * - **Failure modes:** `422` on a personal organization; `404` as for the delete; `409`
   *   `resourceBusy` while another card change runs; `503` when Stripe is down or its circuit is open.
   * - **Side effects:** one or two Stripe updates, the client's `X-Idempotency-Key` forwarded as
   *   Stripe's idempotency key (per organization). Repeating it for the default card is harmless.
   */
  async setDefaultPaymentMethod({
    scope,
    payment_method_id,
    idempotencyKey,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    payment_method_id: string;
    idempotencyKey?: string | undefined;
  }) {
    return this.withCardLock({
      scope,
      change: async () => {
        const { context, card } = await this.requireOrganizationCard({ scope, payment_method_id });
        await this.paymentProvider.setDefaultPaymentMethod({
          providerCustomerId: context.customerId,
          providerSubscriptionId: context.subscription?.provider_subscription_id ?? null,
          paymentMethodId: payment_method_id,
          idempotencyKey: buildStripeIdempotencyKey({
            operation: 'pm-default',
            organizationPublicId: scope.organizationPublicId,
            clientKey: idempotencyKey,
          }),
        });
        const cards = await listStripePaymentMethods({ customerId: context.customerId });
        return {
          card: BillingAccountSerializer.paymentMethod({ row: card, is_default: true }),
          payment_methods: BillingAccountSerializer.paymentMethods({
            rows: cards,
            default_payment_method_id: payment_method_id,
          }),
        };
      },
    });
  }

  /**
   * Runs a card change alone for the organization: the check that a paid plan keeps a card to charge
   * and the change itself are several Stripe calls, so two at once could each pass on the other's card.
   */
  private async withCardLock<T>({
    scope,
    change,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    change: () => Promise<T>;
  }): Promise<T> {
    try {
      return await withRedisLock({
        options: {
          key: `billing:payment-methods:${scope.organizationPublicId}`,
          ttlSeconds: PAYMENT_METHOD_CHANGE_LOCK_TTL_SECONDS,
          waitTimeoutMs: SUBSCRIPTION_CREATE_LOCK_WAIT_MS,
        },
        fn: change,
      });
    } catch (error) {
      if (error instanceof RedisLockUnavailableError) {
        throw new ConflictError('errors:resourceBusy');
      }
      throw error;
    }
  }

  /**
   * The card routes' ownership check: the organization's customer and live subscription,
   * and the card when it is that customer's — else `404`, the same answer for no customer, no such
   * card and another customer's card.
   */
  private async requireOrganizationCard({
    scope,
    payment_method_id,
  }: {
    scope: OrganizationPrincipalDatabaseScope;
    payment_method_id: string;
  }) {
    const context = await this.resolveBillingCustomer(scope);
    const customerId = context.customerId;
    if (!(customerId && isStripeConfigured())) throw new NotFoundError('Payment method');
    const card = await retrieveStripePaymentMethod({ paymentMethodId: payment_method_id });
    const cardCustomerId = typeof card?.customer === 'string' ? card.customer : card?.customer?.id;
    if (!card || cardCustomerId !== customerId) throw new NotFoundError('Payment method');
    return { context: { customerId, subscription: context.subscription }, card };
  }

  /** Resolves the Stripe customer id from the org's active subscription row. */
  private async resolveStripeCustomerId(
    scope: OrganizationPrincipalDatabaseScope,
  ): Promise<string | null> {
    return (await this.resolveBillingCustomer(scope)).customerId;
  }

  /**
   * The organization's live subscription row and its Stripe customer id, read in one unit of work
   * (team-only — `422` on a personal organization).
   */
  private async resolveBillingCustomer(scope: OrganizationPrincipalDatabaseScope) {
    const organization_public_id = scope.organizationPublicId;
    return withAppDatabaseContext({
      scope,
      callback: async () => {
        const organization =
          await this.organizationService.requireOrganizationByPublicId(organization_public_id);
        assertTeamOrganization({ organization, capability: 'BILLING' });
        const subscription = await this.repository.findActiveByOrganization(organization.id);
        return {
          customerId: subscription?.provider_customer_id ?? null,
          subscription: subscription
            ? {
                status: subscription.status,
                provider_subscription_id: subscription.provider_subscription_id,
              }
            : null,
        };
      },
    });
  }
}
