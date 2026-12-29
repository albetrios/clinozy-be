import { z } from 'zod';
import { PAGINATION } from '@/shared/constants/pagination.constants.js';
import { trimmedString, trimmedStringMinMax } from '@/shared/utils/validation/validation.util.js';
import { PAYMENT_METHOD_ID_PATTERN } from './subscription.constants.js';

/** Zod schema for the `:subscription_id` path param (get/update/change-plan/cancel/resume/retry-payment). */
export const subscriptionIdParamsDto = z
  .object({
    subscription_id: trimmedStringMinMax({ min: 1, max: 28 }),
  })
  .strict();

/**
 * Zod schema for the `:payment_method_id` path param of routes 105 and 106:
 * Stripe's `pm_…` card id, checked by shape here — a malformed one is a `400` naming the field.
 */
export const paymentMethodIdParamsDto = z
  .object({
    payment_method_id: z
      .string()
      .regex(PAYMENT_METHOD_ID_PATTERN, 'errors:validation.invalidPaymentMethodId'),
  })
  .strict();

/**
 * Body of the billing actions that take none — `POST /billing/payment-methods/:payment_method_id/default`
 * and `POST /billing/subscriptions/:subscription_id/retry-payment`: absent, `null` or `{}`; any field is a `400`.
 */
export const emptyBillingActionBodyDto = z.object({}).strict().nullish();

/** Zod schema for `POST /api/v1/billing/subscriptions` request body. */
export const CreateSubscriptionDto = z
  .object({
    plan_id: trimmedString().max(255),
    billing_cycle: z.enum(['monthly', 'yearly']),
  })
  .strict();

/** Inferred input type from {@link CreateSubscriptionDto}. */
export type CreateSubscriptionInput = z.infer<typeof CreateSubscriptionDto>;

/**
 * Zod schema for `POST /api/v1/billing/subscriptions/:subscription_id/change-plan`
 * — the target plan's `public_id` and, while the subscription is not paid yet, another billing
 * cycle (absent: the cycle it has). `only_if_unpaid` refuses once the subscription is paid.
 */
export const ChangePlanDto = z
  .object({
    plan_id: trimmedString().max(255),
    billing_cycle: z.enum(['monthly', 'yearly']).optional(),
    only_if_unpaid: z.boolean().optional(),
  })
  .strict();

/** Inferred input type from {@link ChangePlanDto}. */
export type ChangePlanInput = z.infer<typeof ChangePlanDto>;

/**
 * Zod schema for the optional body of `POST /api/v1/billing/subscriptions/:subscription_id/cancel`:
 * absent, `null` or `{}` cancels whatever the subscription is; `only_if_unpaid` refuses once it is paid.
 */
export const CancelSubscriptionDto = z
  .object({ only_if_unpaid: z.boolean().optional() })
  .strict()
  .nullish();

/** Inferred input type from {@link CancelSubscriptionDto}. */
export type CancelSubscriptionInput = z.infer<typeof CancelSubscriptionDto>;

/**
 * Zod schema for the `GET /api/v1/billing/invoices` cursor pagination query. Invoices are proxied
 * from Stripe, so `after` is a Stripe invoice id (`in_*`) fed to Stripe's `starting_after`, and
 * `limit` is capped at Stripe's page maximum (MAX_LIMIT = 100).
 *
 * @remarks
 * `limit` is `.optional()` (not `.default`): a defaulted param serializes as `required` in the
 * OpenAPI document, which misdescribes an optional parameter. The default is applied in the
 * service instead.
 */
export const listInvoicesQueryDto = z
  .object({
    after: z.string().max(512).optional(),
    limit: z.coerce.number().int().min(1).max(PAGINATION.MAX_LIMIT).optional(),
  })
  .strict();

/** Validated query inferred from {@link listInvoicesQueryDto}. */
export type ListInvoicesQueryInput = z.infer<typeof listInvoicesQueryDto>;
