import type { OrganizationBillingContext } from '@/domains/tenancy/sub-domains/organization/organization.types.js';
import type { PlanRecord } from '@/domains/billing/sub-domains/plan/plan.service.js';
import type { OrganizationService } from '@/domains/tenancy/sub-domains/organization/organization.service.js';
import type { PaymentProvider, PaymentProviderCreateResult } from './payment-provider.port.js';
import { omitUndefined } from '@/shared/utils/validation/omit-undefined.util.js';
import {
  isStripeConfigured,
  createStripeCustomer,
  createStripeSubscription,
  detachStripePaymentMethod,
  payStripeInvoice,
  retrieveStripeSubscriptionFirstPayment,
  retrieveStripeSubscriptionLatestInvoice,
  setStripeCustomerDefaultPaymentMethod,
  type StripeFirstPayment,
  type StripeSubscriptionLatestInvoice,
  cancelStripeSubscription,
  resumeStripeSubscription,
  updateStripeSubscription,
  updateStripeSubscriptionQuantity,
  voidStripeInvoice,
} from '@/infrastructure/payment/stripe.client.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { AppError, ConfigurationError, ServiceUnavailableError } from '@/shared/errors/index.js';
import { toClientFacingOutboundError } from '@/infrastructure/outbound/outbound-error.js';
import { env } from '@/shared/config/env.config.js';
import {
  classifyStripePaymentRefusal,
  isStripeResourceMissing,
  readStripeErrorCard,
} from '@/infrastructure/payment/stripe-error.util.js';
import { PAYMENT_RETRY_FAILURE_REASON, PAYMENT_RETRY_STATUS } from './subscription.constants.js';
import { toPaymentRetryFailureReason } from './subscription-payment-retry.util.js';
import type { EndUnpaidSubscriptionOutcome, PaymentRetryOutcome } from './subscription.types.js';

/**
 * The Stripe invoice statuses a payment retry charges: `open`, and `uncollectible` — Stripe pays those too. `paid` answers without a charge;
 * none, `draft` or `void` is no invoice to pay.
 */
const RETRYABLE_INVOICE_STATUSES: ReadonlySet<string> = new Set(['open', 'uncollectible']);

/** Whether a first bill can still be paid — which is also when Stripe lets it be voided. */
function isBillOpen({ invoice }: Pick<StripeFirstPayment, 'invoice'>): boolean {
  return Boolean(invoice?.status && RETRYABLE_INVOICE_STATUSES.has(invoice.status));
}

/**
 * The error a failed Stripe mutation surfaces as — the status it means rather than a blanket 503.
 *
 * @remarks
 * An open circuit or a raw Stripe error maps through `toClientFacingOutboundError` (a declined
 * card → 422, a record Stripe no longer has → 409, an outage → 503 with `Retry-After`); a timeout
 * or network failure is already a 503 from `outboundCall`. One that is our own fault — a bad
 * request, bad credentials — stays the original error: a 500 that reaches Sentry instead of a 503
 * that reads as a Stripe outage.
 */
function toPaymentProviderFailure(error: unknown): unknown {
  if (error instanceof AppError) return error;
  return toClientFacingOutboundError(error) ?? error;
}

/**
 * Builds the Stripe customer email address from the platform's outbound
 * transactional mail domain.
 *
 * @remarks
 * sec-B11: the previous implementation interpolated the tenant-controlled
 * `organization.slug` directly: `billing@${slug}.com`. An organization with
 * slug `google` would be registered with Stripe as `billing@google.com`, and
 * every Stripe-originated email (receipts, dunning, dispute notifications)
 * would land at that external domain. The result is bounced mail, deliverability
 * damage on the legitimate domain, and third-party complaints to AWS / Stripe.
 *
 * Switch to a per-organization plus-addressed mailbox on a domain we own.
 * The domain is derived from `EMAIL_FROM_ADDRESS` (the same address auth /
 * notification mail comes from), so an operator that sets up Stripe MUST
 * already have a verified outbound sender — no new env variable is required.
 * The organization public id is embedded so admin tooling can map a stuck Stripe email
 * back to a local organization at a glance.
 *
 * sec-B finding #19: the prior fallback to a `*@invalid` literal silently
 * accepted a misconfigured environment — Stripe receipts, dunning, and refund
 * notifications would land on a reserved-TLD address (RFC 6761) and bounce
 * permanently. The cross-field env-schema refine (Stripe ⇒ `EMAIL_FROM_ADDRESS`)
 * is the canonical guard; this throw is the boot-time-late fallback so a future
 * loosening of the refine still fails closed rather than silently fanning
 * `@invalid` customers into Stripe.
 */
function buildStripeCustomerEmail(organizationPublicId: string): string {
  const fromAddress = env.EMAIL_FROM_ADDRESS;
  if (!fromAddress) {
    throw new ConfigurationError(
      'EMAIL_FROM_ADDRESS must be configured before creating Stripe customers — otherwise ' +
        'Stripe receipts/dunning land on an unowned domain.',
    );
  }
  const atIndex = fromAddress.lastIndexOf('@');
  if (atIndex < 0) {
    throw new ConfigurationError(
      `EMAIL_FROM_ADDRESS=${fromAddress} is not a valid email — cannot derive Stripe customer domain.`,
    );
  }
  return `billing+${organizationPublicId}@${fromAddress.slice(atIndex + 1)}`;
}

/** Whether Stripe answered a request from its idempotency cache (`Idempotent-Replayed: true`). */
function wasIdempotentReplay(response: unknown): boolean {
  const headers = (response as { lastResponse?: { headers?: Record<string, string | undefined> } })
    ?.lastResponse?.headers;
  return headers?.['idempotent-replayed'] === 'true';
}

/**
 * Stripe implementation of {@link PaymentProvider}.
 *
 * @remarks
 * Mutation paths (`createSubscription`, `cancelSubscriptionAtPeriodEnd`,
 * `resumeSubscription`, `updateSubscriptionPrice`) are **fail-closed**: a Stripe
 * API failure is logged and re-surfaced as a {@link ServiceUnavailableError} so
 * the caller never persists local billing state for a provider mutation that did
 * not succeed. Compensation
 * helpers (`compensateFailedCreate`, `compensatePlanChange`) intentionally swallow
 * their own errors because they run on an already-failing path where the
 * Stripe webhook remains the reconciliation source of truth.
 */
export class StripePaymentProvider implements PaymentProvider {
  constructor(private readonly organizationService: OrganizationService) {}

  isConfigured(): boolean {
    return isStripeConfigured();
  }

  getProviderPriceId({
    plan,
    billingCycle,
  }: {
    plan: PlanRecord;
    billingCycle: 'monthly' | 'yearly';
  }): string | null {
    const priceId =
      billingCycle === 'yearly' ? plan.stripe_price_yearly_id : plan.stripe_price_monthly_id;
    return priceId ?? null;
  }

  async createSubscription(input: {
    organization: OrganizationBillingContext;
    plan: PlanRecord;
    billingCycle: 'monthly' | 'yearly';
    quantity?: number;
    trialEnd?: string;
    idempotencyKey?: string;
  }): Promise<PaymentProviderCreateResult> {
    if (!isStripeConfigured()) return {};

    const stripePriceId = this.getProviderPriceId({
      plan: input.plan,
      billingCycle: input.billingCycle,
    });
    if (!stripePriceId) {
      throw new ConfigurationError('Selected billing cycle has no configured Stripe price ID');
    }

    try {
      let stripeCustomerId = input.organization.stripe_customer_id;
      if (!stripeCustomerId) {
        const customer = await createStripeCustomer({
          email: buildStripeCustomerEmail(input.organization.public_id),
          name: input.organization.name,
          metadata: { organization_id: input.organization.public_id },
          // One customer per organization: keying on the organization public id makes a retried create
          // (after a crash between the Stripe call and the local organization-row commit) return the same
          // customer instead of minting a duplicate.
          idempotencyKey: `customer-create:${input.organization.public_id}`,
        });
        stripeCustomerId = customer.id;
        await this.organizationService.updateStripeCustomerIdForOrganization({
          organization_public_id: input.organization.public_id,
          stripe_customer_id: stripeCustomerId,
        });
      }

      const stripeSubscription = await createStripeSubscription(
        omitUndefined({
          customerId: stripeCustomerId,
          priceId: stripePriceId,
          quantity: input.quantity,
          trialEnd: input.trialEnd
            ? Math.floor(new Date(input.trialEnd).getTime() / 1000)
            : undefined,
          metadata: { organization_id: input.organization.public_id },
          idempotencyKey: input.idempotencyKey,
        }),
      );

      return {
        providerSubscriptionId: stripeSubscription.id,
        providerCustomerId: stripeCustomerId,
        initialStatus: stripeSubscription.status.toUpperCase(),
      };
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.create.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async cancelSubscriptionAtPeriodEnd({
    providerSubscriptionId,
    idempotencyKey,
  }: {
    providerSubscriptionId: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      await cancelStripeSubscription({
        subscriptionId: providerSubscriptionId,
        cancelAtPeriodEnd: true,
        options: idempotencyKey !== undefined ? { idempotencyKey } : undefined,
      });
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.cancel.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async cancelSubscriptionImmediately({
    providerSubscriptionId,
    idempotencyKey,
  }: {
    providerSubscriptionId: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      await cancelStripeSubscription({
        subscriptionId: providerSubscriptionId,
        cancelAtPeriodEnd: false,
        options: idempotencyKey !== undefined ? { idempotencyKey } : undefined,
      });
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.cancel_immediate.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  /**
   * Ends a subscription that is not paid yet, closing its bill first.
   *
   * @remarks
   * - **Algorithm:** read the subscription with its latest invoice; `payment_received` or already
   *   `ended` is the answer. Else void the open invoice — the atomic gate: Stripe refuses it once the
   *   bill is paid, while a `DELETE` of the subscription has no such guard — and only then cancel.
   *   What a voided first bill turns the subscription into is not documented, so the cancel runs
   *   whatever it is, and a subscription that is already gone (`resource_missing`) counts as ended.
   * - **Failure modes:** a void that fails is settled by reading again: paid → `payment_received`,
   *   void or ended after all → go on, still open → a retryable error. An outage throws a 503.
   * - **Side effects:** at most one void and one cancel at Stripe.
   * - **Notes:** a repeat after a crash starts from what Stripe has now, so no call carries the
   *   client's idempotency key: a replayed first answer could hide a payment made since.
   */
  async endUnpaidSubscription({
    providerSubscriptionId,
  }: {
    providerSubscriptionId: string;
  }): Promise<EndUnpaidSubscriptionOutcome> {
    if (!isStripeConfigured()) return 'ended';
    try {
      const payment = await retrieveStripeSubscriptionFirstPayment({
        subscriptionId: providerSubscriptionId,
      });
      const state =
        payment.state === 'unpaid' && payment.invoice && isBillOpen(payment)
          ? await this.closeFirstBill({ providerSubscriptionId, invoiceId: payment.invoice.id })
          : payment.state;
      if (state !== 'unpaid') return state;
    } catch (error) {
      logger.error({ error, providerSubscriptionId }, 'stripe.subscription.end_unpaid.failed');
      throw toPaymentProviderFailure(error);
    }
    try {
      await cancelStripeSubscription({
        subscriptionId: providerSubscriptionId,
        cancelAtPeriodEnd: false,
      });
    } catch (error) {
      if (!isStripeResourceMissing(error)) {
        logger.error({ error, providerSubscriptionId }, 'stripe.subscription.end_unpaid.failed');
        throw toPaymentProviderFailure(error);
      }
    }
    return 'ended';
  }

  /** Voids the first bill and answers where the payment stands then: `unpaid` once it is closed. */
  private async closeFirstBill({
    providerSubscriptionId,
    invoiceId,
  }: {
    providerSubscriptionId: string;
    invoiceId: string;
  }): Promise<StripeFirstPayment['state']> {
    try {
      await voidStripeInvoice({ invoiceId });
      return 'unpaid';
    } catch (error) {
      const payment = await retrieveStripeSubscriptionFirstPayment({
        subscriptionId: providerSubscriptionId,
      });
      logger.warn(
        { error, providerSubscriptionId, state: payment.state },
        'stripe.invoice.void.refused',
      );
      if (payment.state !== 'unpaid' || !isBillOpen(payment)) return payment.state;
      // Still open, so nothing was ended: the same request can be sent again.
      throw (
        toClientFacingOutboundError(error) ??
        (error instanceof AppError
          ? error
          : new ServiceUnavailableError('errors:paymentProviderUnavailable'))
      );
    }
  }

  async isAwaitingFirstPayment({
    providerSubscriptionId,
  }: {
    providerSubscriptionId: string;
  }): Promise<boolean> {
    if (!isStripeConfigured()) return false;
    try {
      const payment = await retrieveStripeSubscriptionFirstPayment({
        subscriptionId: providerSubscriptionId,
      });
      return payment.state === 'unpaid' && isBillOpen(payment);
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.first_payment_read.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async resumeSubscription({
    providerSubscriptionId,
    idempotencyKey,
  }: {
    providerSubscriptionId: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      await resumeStripeSubscription({
        subscriptionId: providerSubscriptionId,
        options: idempotencyKey !== undefined ? { idempotencyKey } : undefined,
      });
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.resume.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async updateSubscriptionPrice({
    providerSubscriptionId,
    providerPriceId,
    idempotencyKey,
  }: {
    providerSubscriptionId: string;
    providerPriceId: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      const updated = await updateStripeSubscription({
        subscriptionId: providerSubscriptionId,
        options: omitUndefined({
          priceId: providerPriceId,
          idempotencyKey,
        }),
      });
      if (wasIdempotentReplay(updated)) {
        // Stripe answered this key's first response without applying the swap again. A failed local
        // write may have moved the subscription back since (compensatePlanChange), so the replay
        // proves nothing about the price Stripe bills now: set it once more, under no replayed key,
        // before the caller writes the row.
        logger.warn({ providerSubscriptionId }, 'stripe.subscription.change_plan.replay_reapplied');
        await updateStripeSubscription({
          subscriptionId: providerSubscriptionId,
          options: { priceId: providerPriceId },
        });
      }
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.change_plan.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async updateSubscriptionQuantity({
    providerSubscriptionId,
    quantity,
    idempotencyKey,
  }: {
    providerSubscriptionId: string;
    quantity: number;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      await updateStripeSubscriptionQuantity({
        subscriptionId: providerSubscriptionId,
        quantity,
        options: idempotencyKey !== undefined ? { idempotencyKey } : undefined,
      });
    } catch (error) {
      logger.error({ error }, 'stripe.subscription.update_quantity.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async detachPaymentMethod({
    paymentMethodId,
    idempotencyKey,
  }: {
    paymentMethodId: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      await detachStripePaymentMethod({
        paymentMethodId,
        options: omitUndefined({ idempotencyKey }),
      });
    } catch (error) {
      logger.error({ error }, 'stripe.payment_method.detach.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  async setDefaultPaymentMethod({
    providerCustomerId,
    providerSubscriptionId,
    paymentMethodId,
    idempotencyKey,
  }: {
    providerCustomerId: string;
    providerSubscriptionId: string | null;
    paymentMethodId: string;
    idempotencyKey?: string | undefined;
  }): Promise<void> {
    if (!isStripeConfigured()) return;
    try {
      await setStripeCustomerDefaultPaymentMethod({
        customerId: providerCustomerId,
        subscriptionId: providerSubscriptionId,
        paymentMethodId,
        idempotencyKey,
      });
    } catch (error) {
      logger.error({ error }, 'stripe.payment_method.set_default.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  /**
   * Charges the subscription's latest invoice again: two Stripe calls — the subscription's latest invoice, then its pay — with the refusals
   * mapped to outcomes before {@link toPaymentProviderFailure}. The card named is the one in Stripe's error, else the default Stripe
   * charges. Any other failure is settled by one more read: an invoice paid meanwhile answers `paid`.
   */
  async retryLatestInvoicePayment({
    providerSubscriptionId,
    idempotencyKey,
  }: {
    providerSubscriptionId: string;
    idempotencyKey?: string | undefined;
  }): Promise<PaymentRetryOutcome | null> {
    if (!isStripeConfigured()) return null;
    let latest: StripeSubscriptionLatestInvoice;
    try {
      latest = await retrieveStripeSubscriptionLatestInvoice({
        subscriptionId: providerSubscriptionId,
      });
    } catch (error) {
      logger.error({ error }, 'stripe.invoice.retry_read.failed');
      throw toPaymentProviderFailure(error);
    }
    const { invoice, hasPaymentMethod, card } = latest;
    if (!invoice) return null;
    if (invoice.status === 'paid') {
      return { status: PAYMENT_RETRY_STATUS.PAID, invoiceId: invoice.id, card: null };
    }
    if (!(invoice.status && RETRYABLE_INVOICE_STATUSES.has(invoice.status))) return null;
    if (!hasPaymentMethod) {
      return {
        status: PAYMENT_RETRY_STATUS.FAILED,
        invoiceId: invoice.id,
        card: null,
        failureReason: PAYMENT_RETRY_FAILURE_REASON.NO_PAYMENT_METHOD,
      };
    }
    try {
      const paid = await payStripeInvoice({
        invoiceId: invoice.id,
        options: omitUndefined({ idempotencyKey }),
      });
      if (paid.status === 'paid') {
        return { status: PAYMENT_RETRY_STATUS.PAID, invoiceId: paid.id, card };
      }
      // A card charge either pays or throws; an invoice still unpaid after the call is finished on
      // Stripe's hosted page, which shows its real state.
      return {
        status: PAYMENT_RETRY_STATUS.REQUIRES_ACTION,
        invoiceId: paid.id,
        card,
        nextActionUrl: paid.hosted_invoice_url ?? invoice.hosted_invoice_url ?? null,
      };
    } catch (error) {
      const refusal = classifyStripePaymentRefusal(error);
      const cardTried = readStripeErrorCard(error) ?? card;
      if (refusal?.kind === 'authentication_required') {
        return {
          status: PAYMENT_RETRY_STATUS.REQUIRES_ACTION,
          invoiceId: invoice.id,
          card: cardTried,
          nextActionUrl: invoice.hosted_invoice_url ?? null,
        };
      }
      if (refusal?.kind === 'card_declined') {
        logger.info(
          { providerSubscriptionId, invoiceId: invoice.id, declineCode: refusal.declineCode },
          'stripe.invoice.pay.declined',
        );
        return {
          status: PAYMENT_RETRY_STATUS.FAILED,
          invoiceId: invoice.id,
          card: cardTried,
          failureReason: toPaymentRetryFailureReason(refusal),
        };
      }
      if (await this.isLatestInvoicePaid(providerSubscriptionId)) {
        return { status: PAYMENT_RETRY_STATUS.PAID, invoiceId: invoice.id, card: null };
      }
      logger.error({ error }, 'stripe.invoice.pay.failed');
      throw toPaymentProviderFailure(error);
    }
  }

  /**
   * Whether the invoice is paid after all: Stripe refuses to pay one that someone else, or its own
   * dunning, paid since it was read. `false` when Stripe cannot be read — the charge's error stands.
   */
  private async isLatestInvoicePaid(providerSubscriptionId: string): Promise<boolean> {
    try {
      const { invoice } = await retrieveStripeSubscriptionLatestInvoice({
        subscriptionId: providerSubscriptionId,
      });
      return invoice?.status === 'paid';
    } catch {
      return false;
    }
  }

  async compensateFailedCreate(providerSubscriptionId: string): Promise<void> {
    try {
      await cancelStripeSubscription({
        subscriptionId: providerSubscriptionId,
        cancelAtPeriodEnd: false,
      });
    } catch (compensationError) {
      logger.error(
        { error: compensationError, providerSubscriptionId },
        'stripe.subscription.create.compensation_failed',
      );
    }
  }

  async compensatePlanChange({
    providerSubscriptionId,
    previousProviderPriceId,
  }: {
    providerSubscriptionId: string;
    previousProviderPriceId: string;
  }): Promise<void> {
    try {
      await updateStripeSubscription({
        subscriptionId: providerSubscriptionId,
        options: {
          priceId: previousProviderPriceId,
        },
      });
    } catch (compensationError) {
      logger.error(
        { error: compensationError, providerSubscriptionId },
        'stripe.subscription.change_plan.compensation_failed',
      );
    }
  }
}
