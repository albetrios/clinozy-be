import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import nock from 'nock';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { audit_outbox } from '@/domains/audit/audit-outbox.schema.js';
import { createTestSubscription } from '@/domains/billing/__tests__/factories/subscription.factory.js';
import { BILLING_PERMISSIONS } from '@/domains/billing/billing.permissions.js';
import {
  createMembership,
  createRoleWithPermissions,
  seedAllPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { stripeCircuit } from '@/infrastructure/resilience/circuit-breaker.js';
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
 * The card routes
 * through the real Stripe client, with Stripe answered by nock: the ownership check, the last card
 * kept while a paid plan is on, the default set on the customer and the subscription, the shape and
 * permission refusals, and Stripe down.
 */
const STRIPE = 'https://api.stripe.com';
const CUSTOMER_ID = 'cus_cardRoutesOwn';
const OTHER_CUSTOMER_ID = 'cus_cardRoutesOther';
const CARD_ID = 'pm_cardRoutesFirst';
const SECOND_CARD_ID = 'pm_cardRoutesSecond';

function stripeCard(options: { id: string; customer: string | null; last4?: string }) {
  return {
    id: options.id,
    object: 'payment_method',
    type: 'card',
    customer: options.customer,
    card: { brand: 'visa', last4: options.last4 ?? '4242', exp_month: 12, exp_year: 2030 },
  };
}

/** The error envelope of a refused request. */
type ErrorBody = {
  error: { code: string; reason?: string; detail: string; errors?: { field: string }[] };
};

function errorOf(response: { json: () => unknown }): ErrorBody['error'] {
  return (response.json() as ErrorBody).error;
}

function stripeCardList(cards: ReturnType<typeof stripeCard>[]) {
  return { object: 'list', url: '/v1/payment_methods', has_more: false, data: cards };
}

describe('Billing cards — list, remove, make default', () => {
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

  /** A team organization, a member with `codes`, and (unless `status` is null) a Stripe-backed row. */
  async function createCardContext(options?: {
    status?: 'ACTIVE' | 'TRIALING' | 'PAST_DUE' | 'INCOMPLETE' | null;
    codes?: readonly string[];
    type?: 'TEAM' | 'PERSONAL';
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
    const status = options?.status === undefined ? 'ACTIVE' : options.status;
    const providerSubscriptionId = `sub_cardRoutes${randomUUID().replaceAll('-', '')}`;
    if (status !== null) {
      const plan = await createTestPlan();
      await createTestSubscription({
        organizationId: organization.id,
        planId: plan.id,
        status,
        providerSubscriptionId,
        providerCustomerId: CUSTOMER_ID,
        createdByUserId: user.id,
      });
    }
    const token = await generateTestToken({
      userId: user.public_id,
      organizationPublicId: organization.public_id,
    });
    return { token, providerSubscriptionId };
  }

  function removeCard(token: string, paymentMethodId = CARD_ID) {
    return injectAuthenticated(app, {
      method: 'DELETE',
      url: testApiPath(`/billing/payment-methods/${paymentMethodId}`),
      token,
    });
  }

  function makeDefault(token: string, options?: { paymentMethodId?: string; key?: string | null }) {
    const key = options?.key === undefined ? `card-default-${randomUUID()}` : options.key;
    return injectAuthenticated(app, {
      method: 'POST',
      url: testApiPath(`/billing/payment-methods/${options?.paymentMethodId ?? CARD_ID}/default`),
      token,
      ...(key === null ? {} : { headers: { 'x-idempotency-key': key } }),
    });
  }

  function nockRetrieveCard(card: ReturnType<typeof stripeCard>) {
    nock(STRIPE).get(`/v1/payment_methods/${card.id}`).reply(200, card);
  }

  function nockListCards(cards: ReturnType<typeof stripeCard>[]) {
    nock(STRIPE)
      .get('/v1/payment_methods')
      .query((query) => query.customer === CUSTOMER_ID && query.type === 'card')
      .reply(200, stripeCardList(cards));
  }

  /** Stripe's subscription as the default-card read asks for it, with its customer expanded. */
  function nockReadDefaults(
    subscriptionId: string,
    defaults: { subscription?: string | null; customer?: string | null },
  ) {
    nock(STRIPE)
      .get(`/v1/subscriptions/${subscriptionId}`)
      .query((query) => Object.values(query).includes('customer'))
      .reply(200, {
        id: subscriptionId,
        object: 'subscription',
        default_payment_method: defaults.subscription ?? null,
        customer: {
          id: CUSTOMER_ID,
          object: 'customer',
          invoice_settings: { default_payment_method: defaults.customer ?? null },
        },
      });
  }

  async function auditRows(action: string) {
    return getOperatorDatabase().select().from(audit_outbox).where(eq(audit_outbox.action, action));
  }

  it('lists the cards with the customer default marked', async () => {
    const { token, providerSubscriptionId } = await createCardContext();
    nockListCards([
      stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }),
      stripeCard({ id: SECOND_CARD_ID, customer: CUSTOMER_ID, last4: '1881' }),
    ]);
    nockReadDefaults(providerSubscriptionId, { customer: SECOND_CARD_ID });

    const response = await injectAuthenticated(app, {
      url: testApiPath('/billing/payment-methods'),
      token,
    });

    expect(response.statusCode).toBe(200);
    expect((response.json() as { data: unknown }).data).toEqual([
      {
        id: CARD_ID,
        brand: 'visa',
        last4: '4242',
        exp_month: 12,
        exp_year: 2030,
        is_default: false,
      },
      {
        id: SECOND_CARD_ID,
        brand: 'visa',
        last4: '1881',
        exp_month: 12,
        exp_year: 2030,
        is_default: true,
      },
    ]);
  });

  it('removes a card while another remains, and audits brand and last 4 only', async () => {
    const { token, providerSubscriptionId } = await createCardContext();
    nockRetrieveCard(stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }));
    nockListCards([
      stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }),
      stripeCard({ id: SECOND_CARD_ID, customer: CUSTOMER_ID }),
    ]);
    nockReadDefaults(providerSubscriptionId, { subscription: SECOND_CARD_ID, customer: CARD_ID });
    nock(STRIPE)
      .post(`/v1/payment_methods/${CARD_ID}/detach`)
      .reply(200, stripeCard({ id: CARD_ID, customer: null }));

    const response = await removeCard(token);

    expect(response.statusCode).toBe(204);
    expect(response.body).toBe('');
    const [audit] = await auditRows('billing.payment_method.delete');
    expect(audit).toMatchObject({
      resource_type: 'payment_method',
      severity: 'WARNING',
      metadata: { card_brand: 'visa', card_last_digits: '4242' },
    });
  });

  it.each(['ACTIVE', 'TRIALING', 'PAST_DUE'] as const)(
    'remove refuses the only card while a paid plan is %s — 409 default_card_in_use',
    async (status) => {
      const { token, providerSubscriptionId } = await createCardContext({ status });
      nockRetrieveCard(stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }));
      nockListCards([stripeCard({ id: CARD_ID, customer: CUSTOMER_ID })]);
      nockReadDefaults(providerSubscriptionId, {});

      const response = await removeCard(token);

      expect(response.statusCode).toBe(409);
      expect(errorOf(response)).toMatchObject({ code: 'conflict', reason: 'default_card_in_use' });
      expect(await auditRows('billing.payment_method.delete')).toEqual([]);
    },
  );

  it.each([
    ['the subscription’s default', { subscription: CARD_ID }],
    ['the customer’s default, with none on the subscription', { customer: CARD_ID }],
  ])(
    'refuses to remove %s while a paid plan is on, though another card is on file',
    async (_label, defaults) => {
      const { token, providerSubscriptionId } = await createCardContext();
      nockRetrieveCard(stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }));
      nockListCards([
        stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }),
        stripeCard({ id: SECOND_CARD_ID, customer: CUSTOMER_ID }),
      ]);
      nockReadDefaults(providerSubscriptionId, defaults);

      const response = await removeCard(token);

      expect(response.statusCode).toBe(409);
      expect(errorOf(response).reason).toBe('default_card_in_use');
    },
  );

  it('of two cards removed at the same moment with no default set, one stays', async () => {
    const { token, providerSubscriptionId } = await createCardContext();
    const cards = [
      stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }),
      stripeCard({ id: SECOND_CARD_ID, customer: CUSTOMER_ID }),
    ];
    let onFile = [...cards];
    for (const card of cards) nockRetrieveCard(card);
    nock(STRIPE)
      .get('/v1/payment_methods')
      .query(true)
      .times(2)
      .reply(200, () => stripeCardList(onFile));
    nockReadDefaults(providerSubscriptionId, {});
    nockReadDefaults(providerSubscriptionId, {});
    let detachPath = '';
    nock(STRIPE)
      .post((path) => {
        detachPath = path;
        return path.endsWith('/detach');
      })
      .reply(200, async () => {
        // Long enough for the other request to read the cards meanwhile, were it not held.
        await new Promise((resolve) => setTimeout(resolve, 500));
        onFile = onFile.filter((card) => !detachPath.includes(card.id));
        return { object: 'payment_method' };
      });

    const responses = await Promise.all([removeCard(token), removeCard(token, SECOND_CARD_ID)]);

    expect(responses.map((response) => response.statusCode).sort()).toEqual([204, 409]);
    expect(onFile).toHaveLength(1);
  });

  it('removes the only card when no paid plan is on (an incomplete subscription)', async () => {
    const { token } = await createCardContext({ status: 'INCOMPLETE' });
    nockRetrieveCard(stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }));
    nock(STRIPE)
      .post(`/v1/payment_methods/${CARD_ID}/detach`)
      .reply(200, stripeCard({ id: CARD_ID, customer: null }));

    expect((await removeCard(token)).statusCode).toBe(204);
  });

  it("remove and make default answer 404 for another organization's card, and touch nothing", async () => {
    const { token } = await createCardContext();
    nock(STRIPE)
      .get(`/v1/payment_methods/${CARD_ID}`)
      .times(2)
      .reply(200, stripeCard({ id: CARD_ID, customer: OTHER_CUSTOMER_ID }));

    const removed = await removeCard(token);
    const defaulted = await makeDefault(token);

    expect(removed.statusCode).toBe(404);
    expect(defaulted.statusCode).toBe(404);
    expect(errorOf(removed).detail).toBe(errorOf(defaulted).detail);
  });

  it('remove answers 404 when Stripe has no such card, and when the organization has no customer', async () => {
    const { token } = await createCardContext();
    nock(STRIPE)
      .get(`/v1/payment_methods/${CARD_ID}`)
      .reply(404, {
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: `No such PaymentMethod: '${CARD_ID}'`,
        },
      });
    expect((await removeCard(token)).statusCode).toBe(404);

    const withoutCustomer = await createCardContext({ status: null });
    expect((await removeCard(withoutCustomer.token)).statusCode).toBe(404);
  });

  // A team that never chose a paid plan has no billing account — card setup says so
  // (422 billing_account_missing) instead of "terminal state", and Stripe is not called.
  it('card setup on a team with no billing account answers 422 billing_account_missing', async () => {
    const { token } = await createCardContext({ status: null });
    const response = await injectAuthenticated(app, {
      method: 'POST',
      url: testApiPath('/billing/payment-methods/setup'),
      token,
      headers: { 'x-idempotency-key': `card-setup-${randomUUID()}` },
    });
    expect(response.statusCode).toBe(422);
    const error = response.json() as { error: { reason?: string; detail?: string } };
    expect(error.error.reason).toBe('billing_account_missing');
    expect(error.error.detail).toBe(
      'Choose a plan first: a card can be added once the clinic has a billing account.',
    );
  });

  it('remove and make default refuse a malformed card id — 400 naming params.payment_method_id', async () => {
    const { token } = await createCardContext();
    for (const response of [
      await removeCard(token, 'card_123'),
      await makeDefault(token, { paymentMethodId: 'pm_' }),
      await removeCard(token, 'pm_has-dash'),
    ]) {
      expect(response.statusCode).toBe(400);
      expect(errorOf(response).errors).toEqual(
        expect.arrayContaining([expect.objectContaining({ field: 'params.payment_method_id' })]),
      );
    }
  });

  it('remove and make default refuse a personal organization — 422', async () => {
    const { token } = await createCardContext({ type: 'PERSONAL', status: null });
    expect((await removeCard(token)).statusCode).toBe(422);
    expect((await makeDefault(token)).statusCode).toBe(422);
  });

  it('make default sets the default on the customer and the subscription, forwarding the key, and answers the cards', async () => {
    const { token, providerSubscriptionId } = await createCardContext();
    const key = `card-default-${randomUUID()}`;
    nockRetrieveCard(stripeCard({ id: SECOND_CARD_ID, customer: CUSTOMER_ID }));
    const stripeKeys: string[] = [];
    nock(STRIPE)
      .post(
        `/v1/customers/${CUSTOMER_ID}`,
        (body) =>
          decodeStripeEncodedForm(body)['invoice_settings[default_payment_method]'] ===
          SECOND_CARD_ID,
      )
      .matchHeader('idempotency-key', (value: string | null) => stripeKeys.push(value ?? '') > 0)
      .reply(200, { id: CUSTOMER_ID, object: 'customer' });
    nock(STRIPE)
      .post(
        `/v1/subscriptions/${providerSubscriptionId}`,
        (body) => decodeStripeEncodedForm(body).default_payment_method === SECOND_CARD_ID,
      )
      .matchHeader('idempotency-key', (value: string | null) => stripeKeys.push(value ?? '') > 0)
      .reply(200, { id: providerSubscriptionId, object: 'subscription' });
    nockListCards([
      stripeCard({ id: CARD_ID, customer: CUSTOMER_ID }),
      stripeCard({ id: SECOND_CARD_ID, customer: CUSTOMER_ID, last4: '1881' }),
    ]);

    const response = await makeDefault(token, { paymentMethodId: SECOND_CARD_ID, key });

    expect(response.statusCode).toBe(200);
    expect(
      (response.json() as { data: { id: string; is_default: boolean }[] }).data.map((card) => [
        card.id,
        card.is_default,
      ]),
    ).toEqual([
      [CARD_ID, false],
      [SECOND_CARD_ID, true],
    ]);
    expect(stripeKeys).toHaveLength(2);
    expect(stripeKeys[0]).toMatch(
      new RegExp(`^pm-default:org_[a-z0-9]{21}:${key}:customer-default$`),
    );
    expect(stripeKeys[1]).toMatch(/:subscription-default$/);
    const [audit] = await auditRows('billing.payment_method.set_default');
    expect(audit).toMatchObject({
      severity: 'WARNING',
      metadata: { card_brand: 'visa', card_last_digits: '4242' },
    });
  });

  it('make default requires X-Idempotency-Key — 422 without one', async () => {
    const { token } = await createCardContext();
    const response = await makeDefault(token, { key: null });
    expect(response.statusCode).toBe(422);
  });

  // A path parameter over the router's 100 characters never reaches the route: the router
  // answers 404 with the normal problem body, not
  // Fastify's raw 414.
  it("a card id longer than the router's 100-character path parameter answers 404 before the shape check", async () => {
    const { token } = await createCardContext();
    const response = await removeCard(token, `pm_${'a'.repeat(120)}`);
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { type: 'request_error', code: 'not_found' } });
    expect(response.body).not.toContain('FST_ERR');
  });

  it('remove and make default answer 503 when Stripe is down', async () => {
    const { token } = await createCardContext();
    nock(STRIPE)
      .get(`/v1/payment_methods/${CARD_ID}`)
      .times(2)
      .reply(
        503,
        { error: { type: 'api_error', message: 'down' } },
        { 'Stripe-Should-Retry': 'false' },
      );

    expect((await removeCard(token)).statusCode).toBe(503);
    expect((await makeDefault(token)).statusCode).toBe(503);
  });

  it('a member without billing permissions is refused the cards and every card change — 403 missing_permission', async () => {
    const { token } = await createCardContext({ codes: ['organization:read'] });

    const responses = [
      await injectAuthenticated(app, { url: testApiPath('/billing/payment-methods'), token }),
      await removeCard(token),
      await makeDefault(token),
    ];

    for (const response of responses) {
      expect(response.statusCode).toBe(403);
      expect(errorOf(response).reason).toBe('missing_permission');
    }
  });
});
