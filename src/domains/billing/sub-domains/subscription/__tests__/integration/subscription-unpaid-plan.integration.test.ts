import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import nock from 'nock';
import type Stripe from 'stripe';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { StripeStandIn } from '@/domains/billing/__tests__/factories/stripe-stand-in.js';
import { createTestSubscription } from '@/domains/billing/__tests__/factories/subscription.factory.js';
import { subscriptions } from '@/domains/billing/sub-domains/subscription/subscription.schema.js';
import {
  createMembership,
  createRoleWithPermissions,
  seedPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { stripeCircuit } from '@/infrastructure/resilience/circuit-breaker.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestPlan } from '@/tests/factories/plan.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { injectAuthenticated } from '@/tests/helpers/test-http-inject.helper.js';
import { createDomainContainers } from '@/worker-containers.js';

const PERMISSIONS = ['subscription:read', 'subscription:manage'];

type SubscriptionBody = { id: string; status: string; plan_id: string; billing_cycle: string };

function dataOf<T = SubscriptionBody>(response: { json: () => unknown }): T {
  return (response.json() as { data: T }).data;
}

function reasonOf(response: { json: () => unknown }): string | undefined {
  return (response.json() as { error: { reason?: string } }).error.reason;
}

/**
 * A plan that is not paid yet, changed or dropped, over HTTP and through the real Stripe client
 * against a Stripe that keeps state ({@link StripeStandIn}). Two promises hold in every case: a
 * payment that lands is never dropped, and there is never a second live subscription.
 */
describe('Billing — an unpaid plan is changed or dropped', () => {
  let app: FastifyInstance;
  let stripe: StripeStandIn;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
    await seedPermissions(PERMISSIONS);
    stripe = new StripeStandIn();
    stripe.install();
  });

  afterEach(async () => {
    nock.cleanAll();
    await stripeCircuit.reset();
  });

  /** A clinic with two billing managers and its subscription, unpaid unless told otherwise. */
  async function createClinic(options: { status?: 'INCOMPLETE' | 'ACTIVE' } = {}) {
    const status = options.status ?? 'INCOMPLETE';
    const tag = randomUUID();
    const plan = await createTestPlan({
      stripePriceMonthlyId: `price_basic_monthly_${tag}`,
      stripePriceYearlyId: `price_basic_yearly_${tag}`,
    });
    const otherPlan = await createTestPlan({
      stripePriceMonthlyId: `price_pro_monthly_${tag}`,
      stripePriceYearlyId: `price_pro_yearly_${tag}`,
    });
    const users = [await createTestUser(), await createTestUser()] as const;
    const organization = await createTestOrganization({ ownerUserId: users[0].id });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: PERMISSIONS,
    });
    for (const user of users) {
      await createMembership({ userId: user.id, organizationId: organization.id, roleId: role.id });
    }
    const [token, otherToken] = await Promise.all(
      users.map((user) =>
        generateTestToken({
          userId: user.public_id,
          organizationPublicId: organization.public_id,
        }),
      ),
    );
    const atStripe = stripe.add({
      status: status.toLowerCase(),
      invoiceStatus: status === 'INCOMPLETE' ? 'open' : 'paid',
      priceId: plan.stripe_price_monthly_id!,
    });
    const row = await createTestSubscription({
      organizationId: organization.id,
      planId: plan.id,
      status,
      providerSubscriptionId: atStripe.id,
      providerCustomerId: 'cus_standIn',
    });
    return {
      organization,
      plan,
      otherPlan,
      token: token!,
      otherToken: otherToken!,
      atStripe,
      subscriptionId: row.public_id,
    };
  }

  function post(options: { token: string; path: string; body?: unknown; key?: string }) {
    return injectAuthenticated(app, {
      method: 'POST',
      url: testApiPath(`/billing/subscriptions${options.path}`),
      token: options.token,
      headers: { 'x-idempotency-key': options.key ?? `unpaid-plan-${randomUUID()}` },
      ...(options.body === undefined ? {} : { payload: options.body as Record<string, unknown> }),
    });
  }

  function changePlan(options: {
    token: string;
    subscriptionId: string;
    planId: string;
    billingCycle?: 'monthly' | 'yearly';
    key?: string;
    onlyIfUnpaid?: boolean;
  }) {
    return post({
      token: options.token,
      path: `/${options.subscriptionId}/change-plan`,
      body: {
        plan_id: options.planId,
        ...(options.billingCycle ? { billing_cycle: options.billingCycle } : {}),
        ...(options.onlyIfUnpaid === undefined ? {} : { only_if_unpaid: options.onlyIfUnpaid }),
      },
      ...(options.key ? { key: options.key } : {}),
    });
  }

  const cancel = (options: { token: string; subscriptionId: string; body?: unknown }) =>
    post({
      token: options.token,
      path: `/${options.subscriptionId}/cancel`,
      ...(options.body === undefined ? {} : { body: options.body }),
    });

  async function rowsOf(organizationId: number) {
    return getOperatorDatabase()
      .select({
        id: subscriptions.public_id,
        status: subscriptions.status,
        plan_id: subscriptions.plan_id,
        billing_cycle: subscriptions.billing_cycle,
        provider_subscription_id: subscriptions.provider_subscription_id,
      })
      .from(subscriptions)
      .where(eq(subscriptions.organization_id, organizationId))
      .orderBy(subscriptions.id);
  }

  const liveRowsOf = async (organizationId: number) =>
    (await rowsOf(organizationId)).filter(({ status }) => status !== 'CANCELED');

  /** What Stripe tells the webhook about a subscription, as of now. */
  function stripeEvent(options: {
    type: 'created' | 'updated' | 'deleted';
    subscriptionId: string;
    status: string;
    priceId: string;
    organizationPublicId: string;
    createdSeconds?: number;
  }): Stripe.Event {
    const now = Math.floor(Date.now() / 1000);
    return {
      id: `evt_${randomUUID()}`,
      type: `customer.subscription.${options.type}`,
      created: options.createdSeconds ?? now + 60,
      data: {
        object: {
          id: options.subscriptionId,
          customer: 'cus_standIn',
          status: options.status,
          cancel_at_period_end: false,
          canceled_at: null,
          metadata: { organization_id: options.organizationPublicId },
          items: {
            data: [
              {
                current_period_start: now,
                current_period_end: now + 86_400,
                price: { id: options.priceId },
              },
            ],
          },
        },
      },
    } as unknown as Stripe.Event;
  }

  const receive = (event: Stripe.Event) =>
    createDomainContainers().billingDomain.stripeWebhookService.handleEvent({ event });

  describe('change-plan', () => {
    it.each(['incomplete_expired', 'incomplete', 'canceled', 'active'] as const)(
      'replaces the unpaid plan, its bill closed first (Stripe then says %s)',
      async (statusAfterVoid) => {
        const clinic = await createClinic();
        stripe.statusAfterVoid = statusAfterVoid;

        const response = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });

        expect(response.statusCode, response.body).toBe(200);
        const created = dataOf(response);
        expect(created).toMatchObject({
          status: 'INCOMPLETE',
          plan_id: clinic.otherPlan.public_id,
          billing_cycle: 'MONTHLY',
        });
        expect(created.id).not.toBe(clinic.subscriptionId);
        // The void alone usually ends it; only one that is still there is cancelled.
        const needsCancel = statusAfterVoid === 'incomplete' || statusAfterVoid === 'active';
        expect(stripe.calls).toEqual([
          'read',
          'void',
          'read',
          ...(needsCancel ? ['cancel'] : []),
          'customer',
          'create',
        ]);
        expect(stripe.live()).toEqual([
          expect.objectContaining({
            priceId: clinic.otherPlan.stripe_price_monthly_id,
            quantity: 2,
          }),
        ]);
        expect(await rowsOf(clinic.organization.id)).toEqual([
          expect.objectContaining({ id: clinic.subscriptionId, status: 'CANCELED' }),
          expect.objectContaining({ id: created.id, status: 'INCOMPLETE' }),
        ]);
      },
    );

    it('moves an unpaid plan from monthly to yearly and back', async () => {
      const clinic = await createClinic();

      const yearly = await changePlan({
        ...clinic,
        planId: clinic.plan.public_id,
        billingCycle: 'yearly',
      });
      expect(yearly.statusCode, yearly.body).toBe(200);
      expect(dataOf(yearly).billing_cycle).toBe('YEARLY');
      expect(stripe.live()).toMatchObject([{ priceId: clinic.plan.stripe_price_yearly_id }]);

      // Another plan without a cycle keeps the one the subscription has now.
      const kept = await changePlan({
        ...clinic,
        subscriptionId: dataOf(yearly).id,
        planId: clinic.otherPlan.public_id,
      });
      expect(dataOf(kept).billing_cycle).toBe('YEARLY');

      const monthly = await changePlan({
        ...clinic,
        subscriptionId: dataOf(kept).id,
        planId: clinic.otherPlan.public_id,
        billingCycle: 'monthly',
      });
      expect(dataOf(monthly).billing_cycle).toBe('MONTHLY');
      expect(stripe.live()).toMatchObject([{ priceId: clinic.otherPlan.stripe_price_monthly_id }]);
    });

    it('the plan and cycle it already has answer the same subscription, its bill untouched', async () => {
      const clinic = await createClinic();

      const response = await changePlan({
        ...clinic,
        planId: clinic.plan.public_id,
        billingCycle: 'monthly',
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(dataOf(response).id).toBe(clinic.subscriptionId);
      expect(stripe.calls).toEqual(['read']);
      expect(clinic.atStripe.invoice.status).toBe('open');
    });

    it('the same plan is started afresh when its bill can no longer be paid', async () => {
      const clinic = await createClinic();
      clinic.atStripe.invoice.status = 'void';

      const response = await changePlan({ ...clinic, planId: clinic.plan.public_id });

      expect(response.statusCode, response.body).toBe(200);
      expect(dataOf(response).id).not.toBe(clinic.subscriptionId);
      expect(stripe.live()).toMatchObject([{ invoice: { status: 'open' } }]);
    });

    it('a plan that cannot be billed ends nothing — 422, no Stripe call', async () => {
      const clinic = await createClinic();
      const unpriced = await createTestPlan();
      const freePlan = await createTestPlan({ priceMonthly: '0.00', priceYearly: '0.00' });

      for (const planId of [unpriced.public_id, freePlan.public_id]) {
        const response = await changePlan({ ...clinic, planId });
        expect(response.statusCode, response.body).toBe(422);
        expect(reasonOf(response)).toBe('plan_not_available_for_billing_cycle');
      }
      expect(stripe.calls).toEqual([]);
      expect(await liveRowsOf(clinic.organization.id)).toMatchObject([
        { id: clinic.subscriptionId, status: 'INCOMPLETE' },
      ]);
    });

    it.each([
      ['before the read', 'read'],
      ['between the read and the void', 'void'],
    ] as const)(
      'a payment landing %s keeps the plan — 409, nothing changed',
      async (_when, step) => {
        const clinic = await createClinic();
        stripe.before(step, () => void stripe.payOnForm(clinic.atStripe.id));

        const response = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });

        expect(response.statusCode, response.body).toBe(409);
        expect(reasonOf(response)).toBe('subscription_payment_received');
        expect(stripe.live()).toEqual([
          expect.objectContaining({ id: clinic.atStripe.id, status: 'active' }),
        ]);
        expect(stripe.calls).not.toContain('cancel');
        // The local status is Stripe's to turn, through the webhook.
        expect(await rowsOf(clinic.organization.id)).toMatchObject([
          { id: clinic.subscriptionId, status: 'INCOMPLETE' },
        ]);
      },
    );

    it('a payment cannot land once the bill is closed', async () => {
      const clinic = await createClinic();
      stripe.statusAfterVoid = 'incomplete';
      let paid: boolean | undefined;
      stripe.before('cancel', () => {
        paid = stripe.payOnForm(clinic.atStripe.id);
      });

      const response = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });

      expect(response.statusCode, response.body).toBe(200);
      expect(paid).toBe(false);
      expect(stripe.charges).toEqual([]);
    });

    it('two people changing it at once leave exactly one live subscription', async () => {
      const clinic = await createClinic();

      const responses = await Promise.all([
        changePlan({ ...clinic, planId: clinic.otherPlan.public_id }),
        changePlan({
          ...clinic,
          token: clinic.otherToken,
          planId: clinic.plan.public_id,
          billingCycle: 'yearly',
        }),
      ]);

      const winners = responses.filter(({ statusCode }) => statusCode === 200);
      const losers = responses.filter(({ statusCode }) => statusCode !== 200);
      expect(winners).toHaveLength(1);
      // The loser waited, read the row again and found it ended.
      expect(losers.map(({ statusCode }) => statusCode)).toEqual([422]);
      expect(stripe.live()).toHaveLength(1);
      expect(stripe.subscriptions.size).toBe(2);
      const live = await liveRowsOf(clinic.organization.id);
      expect(live).toMatchObject([
        { id: dataOf(winners[0]!).id, provider_subscription_id: stripe.live()[0]!.id },
      ]);
    });

    it('a change and a cancel at once leave one live subscription at most, and no orphan', async () => {
      const clinic = await createClinic();

      const [changed, canceled] = await Promise.all([
        changePlan({ ...clinic, planId: clinic.otherPlan.public_id }),
        cancel({ ...clinic, token: clinic.otherToken }),
      ]);

      expect([changed.statusCode, canceled.statusCode].sort()).toEqual([200, 422]);
      const live = await liveRowsOf(clinic.organization.id);
      expect(live.map((row) => row.provider_subscription_id)).toEqual(
        stripe.live().map(({ id }) => id),
      );
      expect(live).toHaveLength(changed.statusCode === 200 ? 1 : 0);
    });

    it('a change and a new subscription at once leave one live subscription', async () => {
      const clinic = await createClinic();

      const [changed, created] = await Promise.all([
        changePlan({ ...clinic, planId: clinic.otherPlan.public_id }),
        post({
          token: clinic.otherToken,
          path: '',
          body: { plan_id: clinic.plan.public_id, billing_cycle: 'monthly' },
        }),
      ]);

      expect(changed.statusCode, changed.body).toBe(200);
      expect(created.statusCode, created.body).toBe(409);
      expect(stripe.live()).toHaveLength(1);
    });

    it('a double click with one key changes it once', async () => {
      const clinic = await createClinic();
      const key = `double-click-${randomUUID()}`;
      const click = () => changePlan({ ...clinic, planId: clinic.otherPlan.public_id, key });

      const responses = await Promise.all([click(), click()]);
      const replay = await click();

      expect(responses.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
      expect(replay.statusCode).toBe(200);
      expect(replay.headers['x-idempotency-replay']).toBe('true');
      expect(stripe.subscriptions.size).toBe(2);
      expect(stripe.live()).toHaveLength(1);
    });

    it.each([
      ['read', 'before'],
      ['void', 'before'],
      ['void', 'after'],
      ['cancel', 'before'],
      ['cancel', 'after'],
    ] as const)(
      'Stripe failing at %s (%s it took effect), then the same request again: one live subscription',
      async (operation, when) => {
        const clinic = await createClinic();
        const key = `retry-after-failure-${randomUUID()}`;
        const request = { ...clinic, planId: clinic.otherPlan.public_id, key };
        stripe.statusAfterVoid = 'active'; // so that a cancel is needed at all
        stripe.failNext(operation, when);

        const first = await changePlan(request);
        // A step that took effect is seen by the read that settles it: the change goes through.
        const settled = when === 'after';
        expect(first.statusCode, first.body).toBe(settled ? 200 : 503);
        if (!settled) {
          expect(await liveRowsOf(clinic.organization.id)).toMatchObject([
            { id: clinic.subscriptionId, status: 'INCOMPLETE' },
          ]);
          const retry = await changePlan(request);
          expect(retry.statusCode, retry.body).toBe(200);
        }

        expect(stripe.live()).toHaveLength(1);
        expect(await liveRowsOf(clinic.organization.id)).toMatchObject([
          {
            plan_id: clinic.otherPlan.id,
            provider_subscription_id: stripe.live()[0]!.id,
          },
        ]);
      },
    );

    it('after a failure half-way, going back to the first plan gives one that can be paid', async () => {
      const clinic = await createClinic();
      stripe.statusAfterVoid = 'active';
      stripe.failNext('cancel', 'before');
      const failed = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });
      expect(failed.statusCode, failed.body).toBe(503);

      const back = await changePlan({ ...clinic, planId: clinic.plan.public_id });

      expect(back.statusCode, back.body).toBe(200);
      expect(stripe.live()).toMatchObject([
        { priceId: clinic.plan.stripe_price_monthly_id, invoice: { status: 'open' } },
      ]);
    });

    it('when the new one cannot be created the clinic has no plan, and subscribing works', async () => {
      const clinic = await createClinic();
      stripe.failNext('create', 'before');

      const failed = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });

      expect(failed.statusCode, failed.body).toBe(503);
      expect(stripe.live()).toEqual([]);
      expect(await liveRowsOf(clinic.organization.id)).toEqual([]);

      const again = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });
      expect(again.statusCode, again.body).toBe(422);

      const created = await post({
        token: clinic.token,
        path: '',
        body: { plan_id: clinic.otherPlan.public_id, billing_cycle: 'monthly' },
      });
      expect(created.statusCode, created.body).toBe(200);
      expect(stripe.live()).toHaveLength(1);
    });

    it('a change goes on when the webhook ended the row first', async () => {
      const clinic = await createClinic();
      stripe.after('void', () =>
        receive(
          stripeEvent({
            type: 'deleted',
            subscriptionId: clinic.atStripe.id,
            status: 'canceled',
            priceId: clinic.plan.stripe_price_monthly_id!,
            organizationPublicId: clinic.organization.public_id,
          }),
        ),
      );

      const response = await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });

      expect(response.statusCode, response.body).toBe(200);
      expect(await liveRowsOf(clinic.organization.id)).toMatchObject([{ id: dataOf(response).id }]);
    });

    it.each([
      ['updated', 'active'],
      ['updated', 'incomplete_expired'],
      ['deleted', 'canceled'],
    ] as const)(
      'a late %s (%s) event of the ended subscription touches neither row',
      async (type, status) => {
        const clinic = await createClinic();
        const created = dataOf(await changePlan({ ...clinic, planId: clinic.otherPlan.public_id }));

        await receive(
          stripeEvent({
            type,
            subscriptionId: clinic.atStripe.id,
            status,
            priceId: clinic.plan.stripe_price_monthly_id!,
            organizationPublicId: clinic.organization.public_id,
          }),
        );

        expect(await rowsOf(clinic.organization.id)).toMatchObject([
          { id: clinic.subscriptionId, status: 'CANCELED', plan_id: clinic.plan.id },
          { id: created.id, status: 'INCOMPLETE', plan_id: clinic.otherPlan.id },
        ]);
      },
    );
  });

  describe('what Stripe refuses or has not told yet', () => {
    it.each(['resource_missing', 'plain_refusal'] as const)(
      'a cancel refused (%s) because the subscription is over by then counts as ended',
      async (endedCancelError) => {
        stripe.endedCancelError = endedCancelError;
        stripe.statusAfterVoid = 'incomplete';
        const over = (clinic: Awaited<ReturnType<typeof createClinic>>) =>
          stripe.before('cancel', () => {
            clinic.atStripe.status = 'incomplete_expired';
          });
        const changing = await createClinic();
        over(changing);
        const changed = await changePlan({ ...changing, planId: changing.otherPlan.public_id });
        expect(changed.statusCode, changed.body).toBe(200);

        const dropping = await createClinic();
        over(dropping);
        const dropped = await cancel(dropping);
        expect(dropped.statusCode, dropped.body).toBe(200);
        expect(await liveRowsOf(dropping.organization.id)).toEqual([]);
      },
    );

    it.each(['change-plan', 'create'] as const)(
      '%s keeps the new subscription when its .created event wrote the row first',
      async (how) => {
        const clinic = await createClinic();
        if (how === 'create') await cancel(clinic);
        stripe.after('create', () =>
          receive(
            stripeEvent({
              type: 'created',
              subscriptionId: stripe.live()[0]!.id,
              status: 'incomplete',
              priceId: clinic.otherPlan.stripe_price_monthly_id!,
              organizationPublicId: clinic.organization.public_id,
            }),
          ),
        );

        const response =
          how === 'create'
            ? await post({
                token: clinic.token,
                path: '',
                body: { plan_id: clinic.otherPlan.public_id, billing_cycle: 'monthly' },
              })
            : await changePlan({ ...clinic, planId: clinic.otherPlan.public_id });

        expect(response.statusCode, response.body).toBe(200);
        expect(stripe.live()).toMatchObject([
          { status: 'incomplete', invoice: { status: 'open' } },
        ]);
        expect(await liveRowsOf(clinic.organization.id)).toMatchObject([
          { id: dataOf(response).id, provider_subscription_id: stripe.live()[0]!.id },
        ]);
      },
    );

    const activeEvent = (
      clinic: Awaited<ReturnType<typeof createClinic>>,
      createdSeconds?: number,
    ) =>
      stripeEvent({
        type: 'updated',
        subscriptionId: clinic.atStripe.id,
        status: 'active',
        priceId: clinic.plan.stripe_price_monthly_id!,
        organizationPublicId: clinic.organization.public_id,
        ...(createdSeconds === undefined ? {} : { createdSeconds }),
      });

    it('an active event of a plan whose bill was voided turns nothing on, and the change can go on', async () => {
      const clinic = await createClinic();
      stripe.statusAfterVoid = 'active';
      stripe.failNext('cancel', 'before');
      const request = { ...clinic, planId: clinic.otherPlan.public_id, onlyIfUnpaid: true };
      expect((await changePlan(request)).statusCode).toBe(503);

      await receive(activeEvent(clinic));

      expect(await rowsOf(clinic.organization.id)).toMatchObject([{ status: 'INCOMPLETE' }]);
      const retry = await changePlan(request);
      expect(retry.statusCode, retry.body).toBe(200);
      expect(stripe.live()).toHaveLength(1);
      expect(stripe.charges).toEqual([]);
    });

    it('a paid plan whose later bill was voided by hand is kept, and its event turns it on', async () => {
      const clinic = await createClinic();
      stripe.payOnForm(clinic.atStripe.id);
      stripe.voidLaterBill(clinic.atStripe.id);

      const change = await changePlan({
        ...clinic,
        planId: clinic.otherPlan.public_id,
        onlyIfUnpaid: true,
      });
      const cancel = await post({
        token: clinic.token,
        path: `/${clinic.subscriptionId}/cancel`,
        body: { only_if_unpaid: true },
      });

      expect([reasonOf(change), reasonOf(cancel)]).toEqual([
        'subscription_payment_received',
        'subscription_payment_received',
      ]);
      expect(stripe.calls).not.toContain('cancel');
      await receive(activeEvent(clinic));
      expect(await rowsOf(clinic.organization.id)).toMatchObject([{ status: 'ACTIVE' }]);
      expect(stripe.live()).toHaveLength(1);
    });

    it('resume of an unpaid plan is refused, so the event of its payment still turns it on', async () => {
      const clinic = await createClinic();
      // The row is a while old and the payment newer than it, but older than the resume.
      const paidAt = Math.floor(Date.now() / 1000) - 5;
      stripe.payOnForm(clinic.atStripe.id);

      const resumed = await post({
        token: clinic.token,
        path: `/${clinic.subscriptionId}/resume`,
      });
      await receive(activeEvent(clinic, paidAt));

      expect(resumed.statusCode, resumed.body).toBe(422);
      expect(reasonOf(resumed)).toBe('subscription_not_paid_yet');
      expect(await rowsOf(clinic.organization.id)).toMatchObject([{ status: 'ACTIVE' }]);
    });
  });

  describe('a paid plan', () => {
    it('changes its price in place, keeping its id and cycle', async () => {
      const clinic = await createClinic({ status: 'ACTIVE' });

      const response = await changePlan({
        ...clinic,
        planId: clinic.otherPlan.public_id,
        billingCycle: 'monthly',
      });

      expect(response.statusCode, response.body).toBe(200);
      expect(dataOf(response)).toMatchObject({
        id: clinic.subscriptionId,
        status: 'ACTIVE',
        billing_cycle: 'MONTHLY',
      });
      expect(stripe.calls).toEqual(['read', 'update']);
      expect(clinic.atStripe.priceId).toBe(clinic.otherPlan.stripe_price_monthly_id);
    });

    it('refuses another cycle — 422 billing_cycle_fixed, no Stripe call', async () => {
      const clinic = await createClinic({ status: 'ACTIVE' });

      const response = await changePlan({
        ...clinic,
        planId: clinic.otherPlan.public_id,
        billingCycle: 'yearly',
      });

      expect(response.statusCode, response.body).toBe(422);
      expect(reasonOf(response)).toBe('billing_cycle_fixed');
      expect(stripe.calls).toEqual([]);
    });

    it('is cancelled at the end of its period', async () => {
      const clinic = await createClinic({ status: 'ACTIVE' });

      const response = await cancel(clinic);

      expect(response.statusCode, response.body).toBe(200);
      expect(dataOf(response)).toMatchObject({ status: 'ACTIVE', cancel_at_period_end: true });
      expect(stripe.calls).toEqual(['update']);
      expect(clinic.atStripe).toMatchObject({ status: 'active', cancelAtPeriodEnd: true });
    });
  });

  describe('cancel', () => {
    it('drops an unpaid plan at once', async () => {
      const clinic = await createClinic();

      const response = await cancel(clinic);

      expect(response.statusCode, response.body).toBe(200);
      expect(dataOf(response)).toMatchObject({ id: clinic.subscriptionId, status: 'CANCELED' });
      expect(clinic.atStripe).toMatchObject({
        status: 'incomplete_expired',
        invoice: { status: 'void' },
      });
    });

    it.each(['read', 'void'] as const)(
      'racing a payment that lands at its %s keeps the paid plan — 409',
      async (step) => {
        const clinic = await createClinic();
        stripe.before(step, () => void stripe.payOnForm(clinic.atStripe.id));

        const response = await cancel(clinic);

        expect(response.statusCode, response.body).toBe(409);
        expect(reasonOf(response)).toBe('subscription_payment_received');
        expect(clinic.atStripe.status).toBe('active');
        expect(await rowsOf(clinic.organization.id)).toMatchObject([{ status: 'INCOMPLETE' }]);
      },
    );

    it('a payment and a cancel sent together: paid and kept, or dropped and never charged', async () => {
      const clinic = await createClinic();
      const payment = (async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return stripe.payOnForm(clinic.atStripe.id);
      })();

      const [response, paid] = await Promise.all([cancel(clinic), payment]);

      expect(response.statusCode, response.body).toBe(paid ? 409 : 200);
      expect(clinic.atStripe.status).toBe(paid ? 'active' : 'incomplete_expired');
      expect(stripe.charges).toHaveLength(paid ? 1 : 0);
    });

    it.each(['void', 'cancel'] as const)(
      'Stripe failing at %s, then a retry: ended once',
      async (operation) => {
        const clinic = await createClinic();
        stripe.statusAfterVoid = 'active';
        stripe.failNext(operation, 'before');

        expect((await cancel(clinic)).statusCode).toBe(503);
        const retry = await cancel(clinic);

        expect(retry.statusCode, retry.body).toBe(200);
        expect(stripe.live()).toEqual([]);
        expect(await liveRowsOf(clinic.organization.id)).toEqual([]);
      },
    );
  });

  describe('only_if_unpaid: the webhook turns the plan on just before the click arrives', () => {
    /** An unpaid clinic whose payment landed and whose row Stripe's event already turned ACTIVE. */
    async function justPaidClinic() {
      const clinic = await createClinic();
      stripe.payOnForm(clinic.atStripe.id);
      await receive(
        stripeEvent({
          type: 'updated',
          subscriptionId: clinic.atStripe.id,
          status: 'active',
          priceId: clinic.plan.stripe_price_monthly_id!,
          organizationPublicId: clinic.organization.public_id,
        }),
      );
      expect(await rowsOf(clinic.organization.id)).toMatchObject([{ status: 'ACTIVE' }]);
      stripe.calls.length = 0;
      return clinic;
    }

    async function expectUntouched(clinic: Awaited<ReturnType<typeof createClinic>>) {
      expect(stripe.calls).toEqual([]);
      expect(clinic.atStripe).toMatchObject({
        status: 'active',
        cancelAtPeriodEnd: false,
        priceId: clinic.plan.stripe_price_monthly_id,
      });
      expect(await rowsOf(clinic.organization.id)).toMatchObject([
        { id: clinic.subscriptionId, status: 'ACTIVE', plan_id: clinic.plan.id },
      ]);
    }

    it('cancel with it keeps the paid plan — 409, nothing changed anywhere', async () => {
      const clinic = await justPaidClinic();

      const response = await cancel({ ...clinic, body: { only_if_unpaid: true } });

      expect(response.statusCode, response.body).toBe(409);
      expect(reasonOf(response)).toBe('subscription_payment_received');
      await expectUntouched(clinic);
    });

    it.each([undefined, {}, { only_if_unpaid: false }])(
      'cancel with the body %j ends the paid plan with its period, as ever',
      async (body) => {
        const clinic = await justPaidClinic();

        const response = await cancel({ ...clinic, body });

        expect(response.statusCode, response.body).toBe(200);
        expect(dataOf(response)).toMatchObject({ status: 'ACTIVE', cancel_at_period_end: true });
      },
    );

    it.each(['monthly', 'yearly'] as const)(
      'change-plan (%s) with it keeps the paid plan — 409, nothing changed anywhere',
      async (billingCycle) => {
        const clinic = await justPaidClinic();

        const response = await changePlan({
          ...clinic,
          planId: clinic.otherPlan.public_id,
          billingCycle,
          onlyIfUnpaid: true,
        });

        expect(response.statusCode, response.body).toBe(409);
        expect(reasonOf(response)).toBe('subscription_payment_received');
        await expectUntouched(clinic);
      },
    );

    it.each([undefined, false])(
      'change-plan with it %s moves the paid plan, as ever',
      async (onlyIfUnpaid) => {
        const clinic = await justPaidClinic();

        const response = await changePlan({
          ...clinic,
          planId: clinic.otherPlan.public_id,
          ...(onlyIfUnpaid === undefined ? {} : { onlyIfUnpaid }),
        });

        expect(response.statusCode, response.body).toBe(200);
        expect(clinic.atStripe.priceId).toBe(clinic.otherPlan.stripe_price_monthly_id);
      },
    );

    it('changes nothing for a plan that is still unpaid, or over', async () => {
      const clinic = await createClinic();
      const request = {
        ...clinic,
        planId: clinic.otherPlan.public_id,
        onlyIfUnpaid: true,
      };

      const changed = await changePlan(request);
      expect(changed.statusCode, changed.body).toBe(200);
      // The old one is over now: today's answer for an ended subscription.
      expect((await changePlan(request)).statusCode).toBe(422);
      expect((await cancel({ ...clinic, body: { only_if_unpaid: true } })).statusCode).toBe(422);

      const dropped = await cancel({
        ...clinic,
        subscriptionId: dataOf(changed).id,
        body: { only_if_unpaid: true },
      });
      expect(dropped.statusCode, dropped.body).toBe(200);
      expect(stripe.live()).toEqual([]);
    });

    it('cancel refuses an unknown field — 400', async () => {
      const clinic = await createClinic();

      expect((await cancel({ ...clinic, body: { unpaid: true } })).statusCode).toBe(400);
    });
  });

  describe('payment-setup', () => {
    const paymentSetup = async (clinic: { token: string; subscriptionId: string }) => {
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath(`/billing/subscriptions/${clinic.subscriptionId}/payment-setup`),
        token: clinic.token,
      });
      expect(response.statusCode, response.body).toBe(200);
      return dataOf<{ client_secret: string | null; payment_received: boolean }>(response);
    };

    it('says when the payment is in, and writes no status', async () => {
      const clinic = await createClinic();
      expect(await paymentSetup(clinic)).toEqual({
        client_secret: expect.stringContaining('_secret_'),
        payment_received: false,
      });

      stripe.payOnForm(clinic.atStripe.id);

      expect(await paymentSetup(clinic)).toEqual({ client_secret: null, payment_received: true });
      expect(await rowsOf(clinic.organization.id)).toMatchObject([{ status: 'INCOMPLETE' }]);
    });

    it('is false for a plan that is on', async () => {
      const clinic = await createClinic({ status: 'ACTIVE' });

      expect(await paymentSetup(clinic)).toEqual({ client_secret: null, payment_received: false });
    });
  });
});
