import Stripe from 'stripe';
import nock from 'nock';
import { describe, expect, test } from 'vitest';

import {
  cancelStripeSubscription,
  retrieveStripeSubscriptionFirstPayment,
  voidStripeInvoice,
} from '@/infrastructure/payment/stripe.client.js';
import { isStripeResourceMissing } from '@/infrastructure/payment/stripe-error.util.js';
import { STRIPE_SHORT_CALL_TIMEOUT_MS } from '@/infrastructure/payment/stripe-timeouts.constants.js';
import { stripeCircuit } from '@/infrastructure/resilience/circuit-breaker.js';

import invoiceVoidFixture from './fixtures/stripe/invoice.void.response.json' with { type: 'json' };
import subscriptionConfirmationSecretFixture from './fixtures/stripe/subscription.retrieve.confirmation-secret.response.json' with {
  type: 'json',
};
import { registerThirdPartyContractTestIsolationHooks } from './helpers/register-contract-test-hooks.js';
import { StripeRetryInvoiceContractSchema } from './schemas/stripe.schemas.js';

registerThirdPartyContractTestIsolationHooks();

const stripeOutboundApiHostname = 'https://api.stripe.com';
const subscriptionId = subscriptionConfirmationSecretFixture.id;
const invoiceId = subscriptionConfirmationSecretFixture.latest_invoice.id;

/**
 * Contract for ending a subscription that is not paid yet: the read of its first bill,
 * `POST /v1/invoices/{id}/void` and `DELETE /v1/subscriptions/{id}`, with the two refusals the code
 * decides on — a bill that is no longer open, and a subscription that is already over. The refusals
 * follow Stripe's documentation; they are not recorded from a live account.
 */
describe('Stripe unpaid subscription contract (`stripe.client`)', () => {
  test.each([
    ['incomplete', 'open', 'unpaid'],
    ['incomplete', 'uncollectible', 'unpaid'],
    ['incomplete', 'void', 'unpaid'],
    ['incomplete', 'paid', 'payment_received'],
    ['active', 'paid', 'payment_received'],
    ['active', 'void', 'unpaid'],
    ['trialing', 'open', 'payment_received'],
    ['past_due', 'open', 'payment_received'],
    ['canceled', 'void', 'ended'],
    ['canceled', 'paid', 'ended'],
    ['incomplete_expired', 'void', 'ended'],
  ] as const)('a %s subscription with a bill %s reads %s', async (status, invoiceStatus, state) => {
    nock(stripeOutboundApiHostname)
      .get(`/v1/subscriptions/${subscriptionId}`)
      .query(() => true)
      .reply(200, {
        ...subscriptionConfirmationSecretFixture,
        status,
        latest_invoice: {
          ...subscriptionConfirmationSecretFixture.latest_invoice,
          status: invoiceStatus,
          billing_reason: 'subscription_create',
        },
      });

    const payment = await retrieveStripeSubscriptionFirstPayment({ subscriptionId });

    expect(payment.state).toBe(state);
    expect(payment.invoice).toEqual({ id: invoiceId, status: invoiceStatus });
    // A secret is handed out only for a bill that can still be paid.
    expect(payment.clientSecret === null).toBe(state !== 'unpaid' || invoiceStatus === 'void');
  });

  test('a later bill voided by hand does not make a paid subscription unpaid', async () => {
    nock(stripeOutboundApiHostname)
      .get(`/v1/subscriptions/${subscriptionId}`)
      .query(() => true)
      .reply(200, {
        ...subscriptionConfirmationSecretFixture,
        status: 'active',
        latest_invoice: {
          ...subscriptionConfirmationSecretFixture.latest_invoice,
          status: 'void',
          billing_reason: 'manual',
        },
      });

    expect(await retrieveStripeSubscriptionFirstPayment({ subscriptionId })).toMatchObject({
      state: 'payment_received',
      isFirstBillVoid: false,
      clientSecret: null,
    });
  });

  test('voidStripeInvoice POSTs /v1/invoices/{id}/void', async () => {
    nock(stripeOutboundApiHostname)
      .post(`/v1/invoices/${invoiceId}/void`)
      .matchHeader('authorization', /^Bearer /)
      .reply(200, invoiceVoidFixture);

    const voided = await voidStripeInvoice({ invoiceId });

    StripeRetryInvoiceContractSchema.parse(invoiceVoidFixture);
    expect(voided).toMatchObject({ id: invoiceId, status: 'void' });
  });

  test('two voids of one invoice never share an idempotency key, so no stale answer is replayed', async () => {
    const keys: string[] = [];
    nock(stripeOutboundApiHostname)
      .post(`/v1/invoices/${invoiceId}/void`)
      .matchHeader('idempotency-key', (value: string | null) => {
        keys.push(value ?? '');
        return true;
      })
      .times(2)
      .reply(200, invoiceVoidFixture);

    await voidStripeInvoice({ invoiceId });
    await voidStripeInvoice({ invoiceId });

    expect(new Set(keys).size).toBe(2);
  });

  test('a paid invoice refuses the void with an invalid request, which does not open the circuit', async () => {
    nock(stripeOutboundApiHostname)
      .post(`/v1/invoices/${invoiceId}/void`)
      .reply(400, {
        error: {
          type: 'invalid_request_error',
          message: 'You can only pass in open invoices. This invoice is paid.',
        },
      });

    const error = await voidStripeInvoice({ invoiceId }).catch((failure: unknown) => failure);

    expect(error).toBeInstanceOf(Stripe.errors.StripeInvalidRequestError);
    expect(isStripeResourceMissing(error)).toBe(false);
    expect(await stripeCircuit.getState()).toBe('CLOSED');
  });

  test('ending a subscription that is already over is resource_missing', async () => {
    nock(stripeOutboundApiHostname)
      .delete(`/v1/subscriptions/${subscriptionId}`)
      .reply(404, {
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: `No such subscription: '${subscriptionId}'`,
          param: 'id',
        },
      });

    const error = await cancelStripeSubscription({
      subscriptionId,
      cancelAtPeriodEnd: false,
    }).catch((failure: unknown) => failure);

    expect(isStripeResourceMissing(error)).toBe(true);
  });

  // The steps of ending an unpaid subscription run under a lock whose lifetime counts each once.
  test.each([
    ['read', 'get', () => retrieveStripeSubscriptionFirstPayment({ subscriptionId })],
    ['void', 'post', () => voidStripeInvoice({ invoiceId })],
    [
      'cancel',
      'delete',
      () =>
        cancelStripeSubscription({
          subscriptionId,
          cancelAtPeriodEnd: false,
          options: { isShortCall: true },
        }),
    ],
  ] as const)('the %s is not repeated by the SDK after a 500', async (_step, method, call) => {
    let attempts = 0;
    nock(stripeOutboundApiHostname)
      .persist()
      .intercept(/.*/, method.toUpperCase())
      .query(() => true)
      .reply(() => {
        attempts += 1;
        return [500, { error: { type: 'api_error', message: 'down' } }];
      });

    await expect(call()).rejects.toBeInstanceOf(Stripe.errors.StripeAPIError);

    expect(attempts).toBe(1);
    expect(STRIPE_SHORT_CALL_TIMEOUT_MS).toBeLessThanOrEqual(10_000);
    nock.cleanAll();
  });
});
