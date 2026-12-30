import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { audit_outbox } from '@/domains/audit/audit-outbox.schema.js';
import { StripeStandIn } from '@/domains/billing/__tests__/factories/stripe-stand-in.js';
import { createTestSubscription } from '@/domains/billing/__tests__/factories/subscription.factory.js';
import { BILLING_PERMISSIONS } from '@/domains/billing/billing.permissions.js';
import { subscriptions } from '@/domains/billing/sub-domains/subscription/subscription.schema.js';
import {
  createMembership,
  createRoleWithPermissions,
  seedAllPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { stripeCircuit } from '@/infrastructure/resilience/circuit-breaker.js';
import enErrors from '@/shared/locales/en/errors.json' with { type: 'json' };
import esErrors from '@/shared/locales/es/errors.json' with { type: 'json' };
import { decodeStripeEncodedForm } from '@/tests/contract/helpers/stripe-form.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestPlan } from '@/tests/factories/plan.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { injectAuthenticated } from '@/tests/helpers/test-http-inject.helper.js';

/**
 * The payment retry through the real
 * Stripe client, with Stripe answered by nock: a past-due subscription's latest open invoice charged
 * once with the card on file and the answer `paid` / `failed` / `requires_action` (a decline is a 200
 * `failed` with a translated message; no card is `failed` without a charge; 3-D Secure is
 * `requires_action` with the hosted invoice page, the Stripe answer unverified against a live
 * test card), the refusals (not past due, no invoice to pay, personal, permissions, shape), the
 * forwarded and replayed idempotency key, and Stripe down.
 */
const STRIPE = 'https://api.stripe.com';
const CUSTOMER_ID = 'cus_retryPaymentOwn';
const CARD_ID = 'pm_retryPaymentCard';
const CARD = { brand: 'visa', last4: '4242' };
const INVOICE_ID = 'in_retryPaymentOpen';
const HOSTED_INVOICE_URL = 'https://invoice.stripe.com/i/acct_retry/test_retry_payment';

type InvoiceStatus = 'draft' | 'open' | 'paid' | 'uncollectible' | 'void';

/** The error envelope of a refused request. */
type ErrorBody = {
  error: { code: string; reason?: string; detail: string; errors?: { field: string }[] };
};

/** The payment retry's answer. */
type RetryBody = {
  data: {
    status: 'paid' | 'failed' | 'requires_action';
    invoice_id: string;
    next_action_url: string | null;
    card: { brand: string; last4: string } | null;
    failure_message?: string;
  };
};

function errorOf(response: { json: () => unknown }): ErrorBody['error'] {
  return (response.json() as ErrorBody).error;
}

function dataOf(response: { json: () => unknown }): RetryBody['data'] {
  return (response.json() as RetryBody).data;
}

/** Stripe's subscription with `latest_invoice` and `customer` expanded. */
function stripeSubscription(options: {
  id: string;
  invoiceStatus: InvoiceStatus | null;
  defaultCard?: null;
}) {
  return {
    id: options.id,
    object: 'subscription',
    status: 'past_due',
    default_payment_method: null,
    default_source: null,
    customer: {
      id: CUSTOMER_ID,
      object: 'customer',
      default_source: null,
      invoice_settings: {
        // Expanded, as the retry asks for it: the card that is tried is named in the answer.
        default_payment_method:
          options.defaultCard === null
            ? null
            : { id: CARD_ID, object: 'payment_method', card: { ...CARD, exp_year: 2030 } },
      },
    },
    latest_invoice:
      options.invoiceStatus === null
        ? null
        : {
            id: INVOICE_ID,
            object: 'invoice',
            status: options.invoiceStatus,
            hosted_invoice_url: HOSTED_INVOICE_URL,
            default_payment_method: null,
            default_source: null,
          },
  };
}

function cardError(options: { code: string; declineCode?: string }) {
  return {
    error: {
      type: 'card_error',
      code: options.code,
      ...(options.declineCode ? { decline_code: options.declineCode } : {}),
      message: 'Your card was declined.',
    },
  };
}

describe('Billing — retry payment', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
    await seedAllPermissions();
  });

  afterEach(async () => {
    const pending = nock.pendingMocks();
    nock.cleanAll();
    await stripeCircuit.reset();
    expect(pending).toEqual([]);
  });

  /** A team organization, a member with `codes`, and (unless `status` is null) its subscription. */
  async function createRetryContext(options?: {
    status?: 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'UNPAID' | 'INCOMPLETE' | 'CANCELED' | null;
    codes?: readonly string[];
    type?: 'TEAM' | 'PERSONAL';
    stripeBacked?: boolean;
  }) {
    const user = await createTestUser();
    const organization = await createTestOrganization({
      ownerUserId: user.id,
      ...(options?.type ? { type: options.type } : {}),
    });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: [
        ...(options?.codes ?? [
          BILLING_PERMISSIONS.SUBSCRIPTION_READ,
          BILLING_PERMISSIONS.SUBSCRIPTION_MANAGE,
        ]),
      ],
    });
    await createMembership({ userId: user.id, organizationId: organization.id, roleId: role.id });
    const status = options?.status === undefined ? 'PAST_DUE' : options.status;
    const providerSubscriptionId = `sub_retryPayment${randomUUID().replaceAll('-', '')}`;
    let subscriptionPublicId = 'sub_aaaaaaaaaaaaaaaaaaaaa';
    if (status !== null) {
      const plan = await createTestPlan();
      const subscription = await createTestSubscription({
        organizationId: organization.id,
        planId: plan.id,
        status,
        providerSubscriptionId: options?.stripeBacked === false ? null : providerSubscriptionId,
        providerCustomerId: CUSTOMER_ID,
        createdByUserId: user.id,
      });
      subscriptionPublicId = subscription.public_id;
    }
    const token = await generateTestToken({
      userId: user.public_id,
      organizationPublicId: organization.public_id,
    });
    return { token, providerSubscriptionId, subscriptionPublicId };
  }

  function retryPayment(options: {
    token: string;
    subscriptionPublicId: string;
    key?: string | null;
    body?: unknown;
    language?: string;
  }) {
    const key = options.key === undefined ? `retry-payment-${randomUUID()}` : options.key;
    return injectAuthenticated(app, {
      method: 'POST',
      url: testApiPath(`/billing/subscriptions/${options.subscriptionPublicId}/retry-payment`),
      token: options.token,
      headers: {
        ...(key === null ? {} : { 'x-idempotency-key': key }),
        ...(options.language ? { 'accept-language': options.language } : {}),
      },
      ...(options.body === undefined ? {} : { payload: options.body as Record<string, unknown> }),
    });
  }

  function nockReadSubscription(subscription: ReturnType<typeof stripeSubscription>) {
    nock(STRIPE)
      .get(`/v1/subscriptions/${subscription.id}`)
      .query(
        (query) =>
          Object.values(query).includes('latest_invoice') &&
          Object.values(query).includes('customer'),
      )
      .reply(200, subscription);
  }

  /** Answers the invoice charge, collecting the idempotency key Stripe received. */
  function nockPayInvoice(options: { status: number; body: unknown; stripeKeys?: string[] }) {
    nock(STRIPE)
      .post(`/v1/invoices/${INVOICE_ID}/pay`, (body) => {
        const form = decodeStripeEncodedForm(body);
        return !('payment_method' in form || 'source' in form);
      })
      .matchHeader('idempotency-key', (value: string | null) => {
        options.stripeKeys?.push(value ?? '');
        return true;
      })
      .reply(options.status, options.body);
  }

  async function auditRows() {
    return getOperatorDatabase()
      .select()
      .from(audit_outbox)
      .where(eq(audit_outbox.action, 'billing.subscription.retry_payment'));
  }

  async function storedStatus(subscriptionPublicId: string) {
    const [row] = await getOperatorDatabase()
      .select({ status: subscriptions.status })
      .from(subscriptions)
      .where(eq(subscriptions.public_id, subscriptionPublicId));
    return row?.status;
  }

  it.each(['PAST_DUE', 'UNPAID'] as const)(
    'a %s subscription: the open invoice is charged once, with the key forwarded, and answers paid',
    async (status) => {
      const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext({
        status,
      });
      const key = `retry-payment-${randomUUID()}`;
      const stripeKeys: string[] = [];
      nockReadSubscription(
        stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open' }),
      );
      nockPayInvoice({
        status: 200,
        body: { id: INVOICE_ID, object: 'invoice', status: 'paid', hosted_invoice_url: null },
        stripeKeys,
      });

      const response = await retryPayment({ token, subscriptionPublicId, key });

      expect(response.statusCode).toBe(200);
      expect(dataOf(response)).toEqual({
        status: 'paid',
        invoice_id: INVOICE_ID,
        next_action_url: null,
        card: CARD,
      });
      expect(stripeKeys).toEqual([
        expect.stringMatching(new RegExp(`^invoice-pay:org_[a-z0-9]{21}:${key}$`)),
      ]);
      // Nothing changes locally: the status follows Stripe's subscription event.
      expect(await storedStatus(subscriptionPublicId)).toBe(status);
      const [audit] = await auditRows();
      expect(audit).toMatchObject({
        metadata: expect.objectContaining({ invoice_id: INVOICE_ID, outcome: 'paid' }),
      });
    },
  );

  it('an uncollectible invoice is charged too', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext({
      status: 'UNPAID',
    });
    nockReadSubscription(
      stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'uncollectible' }),
    );
    nockPayInvoice({
      status: 200,
      body: { id: INVOICE_ID, object: 'invoice', status: 'paid', hosted_invoice_url: null },
    });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(200);
    expect(dataOf(response).status).toBe('paid');
  });

  it('a declined card is a 200 failed with the translated message, not Stripe text', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open' }));
    nockPayInvoice({
      status: 402,
      body: cardError({ code: 'card_declined', declineCode: 'insufficient_funds' }),
    });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(200);
    expect(dataOf(response)).toEqual({
      status: 'failed',
      invoice_id: INVOICE_ID,
      next_action_url: null,
      card: CARD,
      failure_message: enErrors.paymentRetryFailed.insufficientFunds,
    });
    const [audit] = await auditRows();
    expect(audit).toMatchObject({
      metadata: expect.objectContaining({ invoice_id: INVOICE_ID, outcome: 'failed' }),
    });
  });

  it('the failure message follows the request language', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open' }));
    nockPayInvoice({ status: 402, body: cardError({ code: 'expired_card' }) });

    const response = await retryPayment({ token, subscriptionPublicId, language: 'es' });

    expect(response.statusCode).toBe(200);
    expect(dataOf(response).failure_message).toBe(esErrors.paymentRetryFailed.expiredCard);
  });

  it('a lost or stolen card answers the generic decline message', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open' }));
    nockPayInvoice({
      status: 402,
      body: cardError({ code: 'card_declined', declineCode: 'stolen_card' }),
    });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(dataOf(response).failure_message).toBe(enErrors.paymentRetryFailed.declined);
  });

  it('no card on file answers failed without a charge', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nockReadSubscription(
      stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open', defaultCard: null }),
    );

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(200);
    expect(dataOf(response)).toEqual({
      status: 'failed',
      invoice_id: INVOICE_ID,
      next_action_url: null,
      card: null,
      failure_message: enErrors.paymentRetryFailed.noPaymentMethod,
    });
  });

  it('3-D Secure answers requires_action with the hosted invoice page', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open' }));
    nockPayInvoice({
      status: 402,
      body: cardError({ code: 'invoice_payment_intent_requires_action' }),
    });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(200);
    expect(dataOf(response)).toEqual({
      status: 'requires_action',
      invoice_id: INVOICE_ID,
      next_action_url: HOSTED_INVOICE_URL,
      card: CARD,
    });
    const [audit] = await auditRows();
    expect(audit).toMatchObject({
      metadata: expect.objectContaining({ outcome: 'requires_action' }),
    });
  });

  it('an invoice already paid answers paid and charges nothing', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'paid' }));

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(200);
    expect(dataOf(response)).toEqual({
      status: 'paid',
      invoice_id: INVOICE_ID,
      next_action_url: null,
      card: null,
    });
  });

  it('the same key replays the first answer and charges Stripe once', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    const key = `retry-payment-${randomUUID()}`;
    nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus: 'open' }));
    nockPayInvoice({
      status: 402,
      body: cardError({ code: 'card_declined', declineCode: 'insufficient_funds' }),
    });

    const first = await retryPayment({ token, subscriptionPublicId, key });
    const replay = await retryPayment({ token, subscriptionPublicId, key });

    expect(first.statusCode).toBe(200);
    expect(first.headers['x-idempotency-replay']).toBeUndefined();
    expect(replay.statusCode).toBe(200);
    expect(replay.headers['x-idempotency-replay']).toBe('true');
    expect(dataOf(replay)).toEqual(dataOf(first));
  });

  it.each(['ACTIVE', 'TRIALING', 'INCOMPLETE', 'CANCELED'] as const)(
    'a %s subscription is refused — 409 subscription_not_past_due, no Stripe call',
    async (status) => {
      const { token, subscriptionPublicId } = await createRetryContext({ status });

      const response = await retryPayment({ token, subscriptionPublicId });

      expect(response.statusCode).toBe(409);
      expect(errorOf(response)).toMatchObject({
        code: 'conflict',
        reason: 'subscription_not_past_due',
      });
      expect(await auditRows()).toEqual([]);
    },
  );

  it.each(['draft', 'void', null] as const)(
    'a latest invoice %s is nothing to pay — 409 no_open_invoice',
    async (invoiceStatus) => {
      const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
      nockReadSubscription(stripeSubscription({ id: providerSubscriptionId, invoiceStatus }));

      const response = await retryPayment({ token, subscriptionPublicId });

      expect(response.statusCode).toBe(409);
      expect(errorOf(response)).toMatchObject({ code: 'conflict', reason: 'no_open_invoice' });
    },
  );

  it('a subscription Stripe does not back is refused — 409 no_open_invoice, no Stripe call', async () => {
    const { token, subscriptionPublicId } = await createRetryContext({ stripeBacked: false });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response).reason).toBe('no_open_invoice');
  });

  it('a subscription Stripe no longer has — 409 payment_provider_resource_missing', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nock(STRIPE)
      .get(`/v1/subscriptions/${providerSubscriptionId}`)
      .query(() => true)
      .reply(404, {
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: `No such subscription: '${providerSubscriptionId}'`,
        },
      });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(409);
    expect(errorOf(response).reason).toBe('payment_provider_resource_missing');
  });

  it('answers 503 when Stripe is down', async () => {
    const { token, providerSubscriptionId, subscriptionPublicId } = await createRetryContext();
    nock(STRIPE)
      .get(`/v1/subscriptions/${providerSubscriptionId}`)
      .query(() => true)
      .reply(
        503,
        { error: { type: 'api_error', message: 'down' } },
        { 'Stripe-Should-Retry': 'false' },
      );

    expect((await retryPayment({ token, subscriptionPublicId })).statusCode).toBe(503);
  });

  it("another organization's subscription answers 404", async () => {
    const owner = await createRetryContext();
    const other = await createRetryContext({ status: null });

    const response = await retryPayment({
      token: other.token,
      subscriptionPublicId: owner.subscriptionPublicId,
    });

    expect(response.statusCode).toBe(404);
  });

  it('a personal organization is refused — 422, before any lookup', async () => {
    const { token } = await createRetryContext({ type: 'PERSONAL', status: null });

    const response = await retryPayment({
      token,
      subscriptionPublicId: 'sub_aaaaaaaaaaaaaaaaaaaaa',
    });

    expect(response.statusCode).toBe(422);
  });

  it('requires X-Idempotency-Key — 422 without one', async () => {
    const { token, subscriptionPublicId } = await createRetryContext();

    expect((await retryPayment({ token, subscriptionPublicId, key: null })).statusCode).toBe(422);
  });

  it('refuses a body field — 400', async () => {
    const { token, subscriptionPublicId } = await createRetryContext();

    const response = await retryPayment({
      token,
      subscriptionPublicId,
      body: { payment_method_id: CARD_ID },
    });

    expect(response.statusCode).toBe(400);
  });

  it('refuses a malformed subscription id — 400 naming subscription_id', async () => {
    const { token } = await createRetryContext({ status: null });

    const response = await retryPayment({ token, subscriptionPublicId: 'not-a-public-id' });

    expect(response.statusCode).toBe(400);
    expect(errorOf(response).errors).toEqual(
      expect.arrayContaining([expect.objectContaining({ field: 'subscription_id' })]),
    );
  });

  it('a member without billing permissions is refused — 403 missing_permission', async () => {
    const { token, subscriptionPublicId } = await createRetryContext({
      codes: ['organization:read'],
    });

    const response = await retryPayment({ token, subscriptionPublicId });

    expect(response.statusCode).toBe(403);
    expect(errorOf(response).reason).toBe('missing_permission');
  });

  describe('two people at once, against a Stripe that keeps state', () => {
    let stripe: StripeStandIn;

    beforeEach(() => {
      stripe = new StripeStandIn();
      stripe.install();
    });

    // The outer hook expects every interceptor used up; these persist.
    afterEach(() => nock.cleanAll());

    async function overdueClinic() {
      const context = await createRetryContext();
      const atStripe = stripe.add({
        status: 'past_due',
        invoiceStatus: 'open',
        priceId: 'price_overdue',
      });
      await getOperatorDatabase()
        .update(subscriptions)
        .set({ provider_subscription_id: atStripe.id })
        .where(eq(subscriptions.public_id, context.subscriptionPublicId));
      return { ...context, atStripe };
    }

    it('Pay now pressed twice at once charges the bill once, and both read paid', async () => {
      const clinic = await overdueClinic();
      // Slow enough that, without the lock, both would read the bill open before either pays it.
      stripe.latencyMs = 200;

      const responses = await Promise.all([retryPayment(clinic), retryPayment(clinic)]);

      expect(responses.map(({ statusCode }) => statusCode)).toEqual([200, 200]);
      expect(responses.map((response) => dataOf(response).status)).toEqual(['paid', 'paid']);
      // One answer names the card it charged; the other charged nothing.
      expect(responses.map((response) => dataOf(response).card)).toEqual(
        expect.arrayContaining([CARD, null]),
      );
      expect(stripe.charges).toEqual([clinic.atStripe.invoice.id]);
      expect(stripe.calls.filter((call) => call === 'pay')).toHaveLength(1);
    });

    it('a bill paid elsewhere between the read and the charge answers paid, not an error', async () => {
      const clinic = await overdueClinic();
      stripe.before('pay', () => void stripe.payOnForm(clinic.atStripe.id));

      const response = await retryPayment(clinic);

      expect(response.statusCode, response.body).toBe(200);
      expect(dataOf(response)).toMatchObject({ status: 'paid', card: null });
      expect(stripe.charges).toHaveLength(1);
    });

    it('a refusal names the card that was tried, and a good card then pays', async () => {
      const clinic = await overdueClinic();
      stripe.card = { brand: 'mastercard', last4: '0002', declineCode: 'insufficient_funds' };

      expect(dataOf(await retryPayment(clinic))).toMatchObject({
        status: 'failed',
        card: { brand: 'mastercard', last4: '0002' },
      });

      stripe.card = CARD;
      expect(dataOf(await retryPayment(clinic))).toMatchObject({ status: 'paid', card: CARD });
      expect(stripe.charges).toHaveLength(1);
    });
  });
});
