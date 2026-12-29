import Stripe from 'stripe';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Ending a subscription that is not paid yet: the bill is closed before the subscription is, so a
 * payment that lands meanwhile is found and kept, and a repeat after any failure starts from what
 * Stripe has now.
 */

const stripeMocks = vi.hoisted(() => ({
  isStripeConfigured: vi.fn(() => true),
  retrieveStripeSubscriptionFirstPayment: vi.fn(),
  voidStripeInvoice: vi.fn(),
  cancelStripeSubscription: vi.fn(),
}));

vi.mock('@/infrastructure/payment/stripe.client.js', () => stripeMocks);

vi.mock('@/shared/config/env.config.js', () => ({ env: {} }));

const outboundErrorMocks = vi.hoisted(() => ({
  toClientFacingOutboundError: vi.fn((_error: unknown): unknown => null),
}));

vi.mock('@/infrastructure/outbound/outbound-error.js', () => outboundErrorMocks);

vi.mock('@/shared/utils/infrastructure/logger.util.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { StripePaymentProvider } from '@/domains/billing/sub-domains/subscription/stripe-payment-provider.js';

const provider = new StripePaymentProvider({} as never);
const end = () => provider.endUnpaidSubscription({ providerSubscriptionId: 'sub_unpaid' });

function firstPayment(state: 'unpaid' | 'payment_received' | 'ended', status: string | null) {
  return { state, invoice: status && { id: 'in_first', status }, clientSecret: null };
}

function invalidRequest(code?: string) {
  return new Stripe.errors.StripeInvalidRequestError({
    message: 'refused',
    type: 'invalid_request_error',
    ...(code ? { code } : {}),
  });
}

describe('StripePaymentProvider.endUnpaidSubscription', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    stripeMocks.isStripeConfigured.mockReturnValue(true);
    outboundErrorMocks.toClientFacingOutboundError.mockReturnValue(null);
    stripeMocks.retrieveStripeSubscriptionFirstPayment.mockResolvedValue(
      firstPayment('unpaid', 'open'),
    );
  });

  it.each(['open', 'uncollectible'])('voids the %s bill, then cancels', async (status) => {
    stripeMocks.retrieveStripeSubscriptionFirstPayment.mockResolvedValue(
      firstPayment('unpaid', status),
    );

    await expect(end()).resolves.toBe('ended');

    expect(stripeMocks.voidStripeInvoice).toHaveBeenCalledWith({ invoiceId: 'in_first' });
    expect(stripeMocks.cancelStripeSubscription).toHaveBeenCalledWith({
      subscriptionId: 'sub_unpaid',
      cancelAtPeriodEnd: false,
      options: { isShortCall: true },
    });
    expect(stripeMocks.voidStripeInvoice.mock.invocationCallOrder[0]).toBeLessThan(
      stripeMocks.cancelStripeSubscription.mock.invocationCallOrder[0]!,
    );
  });

  it.each(['void', 'draft', null])(
    'a bill nobody can pay (%s) needs no void — the repeat after a crash between the two',
    async (status) => {
      stripeMocks.retrieveStripeSubscriptionFirstPayment.mockResolvedValue(
        firstPayment('unpaid', status),
      );

      await expect(end()).resolves.toBe('ended');

      expect(stripeMocks.voidStripeInvoice).not.toHaveBeenCalled();
      expect(stripeMocks.cancelStripeSubscription).toHaveBeenCalledTimes(1);
    },
  );

  it.each(['payment_received', 'ended'] as const)('%s at once touches nothing', async (state) => {
    stripeMocks.retrieveStripeSubscriptionFirstPayment.mockResolvedValue(
      firstPayment(state, 'paid'),
    );

    await expect(end()).resolves.toBe(state);

    expect(stripeMocks.voidStripeInvoice).not.toHaveBeenCalled();
    expect(stripeMocks.cancelStripeSubscription).not.toHaveBeenCalled();
  });

  it('a refused void of a bill that got paid is payment_received, never a cancel', async () => {
    stripeMocks.retrieveStripeSubscriptionFirstPayment
      .mockResolvedValueOnce(firstPayment('unpaid', 'open'))
      .mockResolvedValueOnce(firstPayment('payment_received', 'paid'));
    stripeMocks.voidStripeInvoice.mockRejectedValue(invalidRequest());

    await expect(end()).resolves.toBe('payment_received');
    expect(stripeMocks.cancelStripeSubscription).not.toHaveBeenCalled();
  });

  it('a failed void that took effect after all goes on to the cancel', async () => {
    stripeMocks.retrieveStripeSubscriptionFirstPayment
      .mockResolvedValueOnce(firstPayment('unpaid', 'open'))
      .mockResolvedValueOnce(firstPayment('unpaid', 'void'));
    stripeMocks.voidStripeInvoice.mockRejectedValue(
      new Stripe.errors.StripeConnectionError({ message: 'ECONNRESET' }),
    );

    await expect(end()).resolves.toBe('ended');
    expect(stripeMocks.cancelStripeSubscription).toHaveBeenCalledTimes(1);
  });

  it('a refused void of a bill still open is a retryable 503, never a 500', async () => {
    stripeMocks.voidStripeInvoice.mockRejectedValue(invalidRequest());

    await expect(end()).rejects.toMatchObject({ statusCode: 503 });
    expect(stripeMocks.cancelStripeSubscription).not.toHaveBeenCalled();
  });

  it('a void that ended the subscription needs no cancel', async () => {
    stripeMocks.retrieveStripeSubscriptionFirstPayment
      .mockResolvedValueOnce(firstPayment('unpaid', 'open'))
      .mockResolvedValueOnce(firstPayment('ended', 'void'));

    await expect(end()).resolves.toBe('ended');
    expect(stripeMocks.cancelStripeSubscription).not.toHaveBeenCalled();
  });

  it.each(['resource_missing', undefined])(
    'a cancel refused (code %s) is settled by a read: over by then is ended',
    async (code) => {
      stripeMocks.retrieveStripeSubscriptionFirstPayment
        .mockResolvedValueOnce(firstPayment('unpaid', 'open'))
        .mockResolvedValueOnce(firstPayment('unpaid', 'void'))
        .mockResolvedValueOnce(firstPayment('ended', 'void'));
      stripeMocks.cancelStripeSubscription.mockRejectedValue(invalidRequest(code));

      await expect(end()).resolves.toBe('ended');
    },
  );

  it('any other failure of the cancel is an error', async () => {
    const outage = new Stripe.errors.StripeAPIError({ message: 'down', type: 'api_error' });
    stripeMocks.cancelStripeSubscription.mockRejectedValue(outage);

    await expect(end()).rejects.toBe(outage);
  });

  it('a read that fails ends nothing', async () => {
    const outage = new Stripe.errors.StripeAPIError({ message: 'down', type: 'api_error' });
    stripeMocks.retrieveStripeSubscriptionFirstPayment.mockRejectedValue(outage);

    await expect(end()).rejects.toBe(outage);
    expect(stripeMocks.voidStripeInvoice).not.toHaveBeenCalled();
  });
});
