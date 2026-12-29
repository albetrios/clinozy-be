import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT } from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { BILLING_PERMISSIONS } from '@/domains/billing/billing.permissions.js';
import type { SubscriptionService } from './subscription.service.js';
import { createSubscriptionController } from './subscription.controller.js';
import {
  CancelSubscriptionDto,
  ChangePlanDto,
  CreateSubscriptionDto,
  emptyBillingActionBodyDto,
  paymentMethodIdParamsDto,
  subscriptionIdParamsDto,
} from './subscription.dto.js';

/**
 * Fastify plugin factory that mounts the organization-scoped subscription
 * endpoints (CRUD + change-plan / cancel / resume / retry-payment). All routes require auth
 * and a {@link BILLING_PERMISSIONS} permission; create additionally enforces
 * the `X-Idempotency-Key` header (`idempotencyRequired: true`) on externally
 * mutating billing routes.
 */
export function subscriptionRoutes(service: SubscriptionService): FastifyPluginAsync {
  const controller = createSubscriptionController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/subscriptions',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_READ)],
        schema: {
          summary: 'List subscriptions',
          description:
            'Returns all subscriptions for the organization. Requires SUBSCRIPTION_READ permission.',
          tags: ['Subscription'],
        },
      },
      controller.listSubscriptions,
    );
    zodApplication.get<{ Params: { subscription_id: string } }>(
      '/subscriptions/:subscription_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_READ)],
        schema: {
          summary: 'Get subscription',
          description:
            'Returns a single subscription with its current status. Requires SUBSCRIPTION_READ permission.',
          tags: ['Subscription'],
          params: subscriptionIdParamsDto,
        },
      },
      controller.getSubscription,
    );
    zodApplication.post(
      '/subscriptions',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        schema: {
          summary: 'Create subscription',
          description:
            'Creates a new subscription for the organization. Only one active subscription is allowed. A plan without a price for the billing cycle answers 422 `plan_not_available_for_billing_cycle`. Requires SUBSCRIPTION_MANAGE permission. Send an `X-Idempotency-Key` header (min 16 characters) on this write — the key is forwarded to Stripe when billing is configured. See docs/reference/reliability/idempotency.md.',
          tags: ['Subscription'],
          body: CreateSubscriptionDto,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
      },
      controller.createSubscription,
    );
    zodApplication.post<{ Params: { subscription_id: string } }>(
      '/subscriptions/:subscription_id/change-plan',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        schema: {
          summary: 'Change subscription plan',
          description:
            "Upgrades or downgrades the subscription to a different plan. Proration is applied automatically. While the subscription is `INCOMPLETE` (not paid yet) it is replaced: its bill is closed, it is ended and a new subscription starts with the picked plan and the optional `billing_cycle` — the answer is the new subscription, with its own id; picking the plan and cycle it already has changes nothing. When its bill got paid meanwhile: 409 `subscription_payment_received`, nothing changed. On any other status a `billing_cycle` other than the subscription's answers 422 `billing_cycle_fixed`. With `only_if_unpaid` `true` a subscription that is paid by now (any status but `INCOMPLETE` or an ended one) answers 409 `subscription_payment_received` and nothing changes. A plan without a price for the subscription's billing cycle answers 422 `plan_not_available_for_billing_cycle`; a paid plan from a free subscription the payment provider does not know answers 422 `subscription_required` (subscribe to it instead). Requires SUBSCRIPTION_MANAGE permission. Send an `X-Idempotency-Key` header (min 16 characters) on this write — the key is forwarded to Stripe when billing is configured. See docs/reference/reliability/idempotency.md.",
          tags: ['Subscription'],
          params: subscriptionIdParamsDto,
          body: ChangePlanDto,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
      },
      controller.changePlan,
    );
    zodApplication.post<{ Params: { subscription_id: string } }>(
      '/subscriptions/:subscription_id/cancel',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
        schema: {
          summary: 'Cancel subscription',
          description:
            'Cancels the subscription. By default, access continues until the end of the current billing period. An `INCOMPLETE` (not paid yet) subscription ends at once; when its bill got paid meanwhile the answer is 409 `subscription_payment_received` and nothing is ended. The body is optional: with `only_if_unpaid` `true` a subscription that is paid by now answers the same 409 instead of being set to end. Requires SUBSCRIPTION_MANAGE permission. Send an `X-Idempotency-Key` header (min 16 characters) on this write — the key is forwarded to Stripe when billing is configured. See docs/reference/reliability/idempotency.md.',
          tags: ['Subscription'],
          params: subscriptionIdParamsDto,
          body: CancelSubscriptionDto,
        },
      },
      controller.cancelSubscription,
    );
    zodApplication.post<{ Params: { subscription_id: string } }>(
      '/subscriptions/:subscription_id/resume',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
        schema: {
          summary: 'Resume cancelled subscription',
          description:
            'Resumes a subscription that was previously cancelled but has not yet expired. One that is not paid yet (`INCOMPLETE`) answers 422 `subscription_not_paid_yet`. Requires SUBSCRIPTION_MANAGE permission. Send an `X-Idempotency-Key` header (min 16 characters) on this write — the key is forwarded to Stripe when billing is configured. See docs/reference/reliability/idempotency.md.',
          tags: ['Subscription'],
          params: subscriptionIdParamsDto,
        },
      },
      controller.resumeSubscription,
    );
    zodApplication.post<{ Params: { subscription_id: string } }>(
      '/subscriptions/:subscription_id/retry-payment',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
        schema: {
          summary: 'Retry a failed subscription payment',
          description:
            "Charges the past-due subscription's latest open (or uncollectible) Stripe invoice again with the default card, and answers how it went: `status` `paid`, `failed` (the card was refused or no card is on file — `failure_message` says why, in the request language) or `requires_action` (the card holder must confirm, 3-D Secure — `next_action_url` is Stripe's hosted invoice page), each a 200 with the invoice's `invoice_id` and `card` (`brand` and `last4` of the card that was tried, `null` when none was or it is not known). An invoice already paid answers `paid` and charges nothing. Allowed while the subscription is `PAST_DUE` or `UNPAID`, else 409 `subscription_not_past_due`; no invoice to pay is 409 `no_open_invoice`. Nothing changes locally: the status moves to `ACTIVE` when Stripe's subscription event lands. No body. Team organizations only. Requires SUBSCRIPTION_MANAGE permission. Send an `X-Idempotency-Key` header (min 16 characters) on this write — the key is forwarded to Stripe, and the same key replays the first answer, so a new try after `failed` needs a new key. See docs/reference/reliability/idempotency.md.",
          tags: ['Subscription'],
          params: subscriptionIdParamsDto,
          body: emptyBillingActionBodyDto,
        },
      },
      controller.retryPayment,
    );
    zodApplication.get<{ Params: { subscription_id: string } }>(
      '/subscriptions/:subscription_id/payment-setup',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_READ)],
        schema: {
          summary: 'Get payment setup for incomplete subscription',
          description:
            'Returns the Stripe PaymentIntent client_secret for an INCOMPLETE subscription so the frontend can confirm the first payment. `payment_received` is `true`, with a `null` secret, once the bill of an INCOMPLETE subscription is paid at Stripe: there is nothing left to pay, and the status turns when the Stripe event lands. Requires SUBSCRIPTION_READ permission.',
          tags: ['Subscription'],
          params: subscriptionIdParamsDto,
        },
      },
      controller.getPaymentSetup,
    );
    zodApplication.get(
      '/invoices',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_READ)],
        schema: {
          summary: 'List billing invoices',
          description:
            "Returns Stripe invoices for the active organization's billing customer. Requires SUBSCRIPTION_READ.",
          tags: ['Subscription'],
        },
      },
      controller.listInvoices,
    );
    zodApplication.get(
      '/payment-methods',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_READ)],
        schema: {
          summary: 'List payment methods',
          description:
            "Returns card payment methods saved for the organization's Stripe customer. Requires SUBSCRIPTION_READ.",
          tags: ['Subscription'],
        },
      },
      controller.listPaymentMethods,
    );
    zodApplication.delete<{ Params: { payment_method_id: string } }>(
      '/payment-methods/:payment_method_id',
      {
        config: {
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
        schema: {
          summary: 'Remove payment method',
          description:
            "Removes a card from the organization's Stripe customer. `{payment_method_id}` is Stripe's `pm_…` card id; a card that is not this organization's answers 404. While a paid plan is on (active, past due, unpaid or trialing) neither the only card nor the default one — the card the plan is charged to — can be removed: `409 default_card_in_use`; add another card or make another one the default first. Team organizations only. Requires SUBSCRIPTION_MANAGE permission.",
          tags: ['Subscription'],
          params: paymentMethodIdParamsDto,
        },
      },
      controller.deletePaymentMethod,
    );
    zodApplication.post<{ Params: { payment_method_id: string } }>(
      '/payment-methods/:payment_method_id/default',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
        schema: {
          summary: 'Set default payment method',
          description:
            "Makes the card the default — the Stripe customer's invoice default and the live subscription's — and answers the organization's cards with `is_default`. `{payment_method_id}` is Stripe's `pm_…` card id; a card that is not this organization's answers 404. Repeating it for the default card gives the same answer. No body. Team organizations only. Requires SUBSCRIPTION_MANAGE permission. Send an `X-Idempotency-Key` header (min 16 characters) on this write — the key is forwarded to Stripe. See docs/reference/reliability/idempotency.md.",
          tags: ['Subscription'],
          params: paymentMethodIdParamsDto,
          body: emptyBillingActionBodyDto,
        },
      },
      controller.setDefaultPaymentMethod,
    );
    zodApplication.post(
      '/payment-methods/setup',
      {
        config: {
          idempotencyRequired: true,
          ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config,
        },
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE)],
        schema: {
          summary: 'Create payment method setup',
          description:
            'Returns a SetupIntent client_secret so the frontend can collect a new card in-app. Before the organization has a billing account it answers 422 `billing_account_missing` — choose a plan first. Requires SUBSCRIPTION_MANAGE and X-Idempotency-Key.',
          tags: ['Subscription'],
        },
      },
      controller.createPaymentMethodSetup,
    );
  };
}
