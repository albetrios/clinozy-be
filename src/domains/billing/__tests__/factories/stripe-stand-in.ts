import { randomUUID } from 'node:crypto';
import nock from 'nock';
import {
  decodeStripeEncodedForm,
  type StripeEncodedFlatForm,
} from '@/tests/contract/helpers/stripe-form.js';

const STRIPE = 'https://api.stripe.com';
const ENDED_STATUSES: ReadonlySet<string> = new Set(['canceled', 'incomplete_expired']);
const VOIDABLE_STATUSES: ReadonlySet<string> = new Set(['open', 'uncollectible']);

/** The Stripe calls the billing code makes, as {@link StripeStandIn} names them. */
export type StripeOperation = 'read' | 'create' | 'update' | 'cancel' | 'void' | 'pay' | 'customer';

type StandInCard = { brand: string; last4: string; declineCode?: string };

type StandInSubscription = {
  id: string;
  status: string;
  priceId: string;
  quantity: number;
  cancelAtPeriodEnd: boolean;
  organizationId: string | undefined;
  invoice: { id: string; status: string; reason?: string };
};

type StripeAnswer = [number, unknown, Record<string, string>?];

function invalidRequest(message: string): StripeAnswer {
  return [400, { error: { type: 'invalid_request_error', message } }];
}

function outage(): StripeAnswer {
  // `Stripe-Should-Retry: false` keeps the SDK from repeating the call on its own.
  return [
    500,
    { error: { type: 'api_error', message: 'down' } },
    { 'Stripe-Should-Retry': 'false' },
  ];
}

/**
 * A local Stripe that remembers: subscriptions, their first bill, the default card and every charge,
 * behind the real Stripe client (nock answers `api.stripe.com`).
 *
 * @remarks
 * It keeps the documented rules the unpaid-plan code rests on: only an `open` or `uncollectible`
 * invoice can be voided or paid; voiding the first bill ends an `incomplete` subscription
 * (`incomplete_expired`, https://docs.stripe.com/billing/invoices/subscription) — `statusAfterVoid`
 * plays another outcome; ending a subscription has no guard at all, a paid one ends too; the price of
 * an `incomplete` one cannot change; a repeated idempotency key gets the first answer again, a 500
 * included. What ending an ended one answers is not documented: `endedCancelError` picks the error.
 */
export class StripeStandIn {
  readonly subscriptions = new Map<string, StandInSubscription>();
  /** The operations Stripe received, in order. */
  readonly calls: StripeOperation[] = [];
  /** The invoices money was taken for, one entry per charge. */
  readonly charges: string[] = [];
  /** The default card of the customer. */
  card: StandInCard | null = { brand: 'visa', last4: '4242' };
  statusAfterVoid: 'incomplete' | 'incomplete_expired' | 'canceled' | 'active' =
    'incomplete_expired';
  endedCancelError: 'resource_missing' | 'plain_refusal' = 'resource_missing';
  /** How long Stripe takes to answer, so that requests sent together overlap. */
  latencyMs = 15;

  private readonly beforeHooks = new Map<StripeOperation, () => void | Promise<void>>();
  private readonly afterHooks = new Map<StripeOperation, () => void | Promise<void>>();
  private readonly failures = new Map<StripeOperation, 'before' | 'after'>();
  private readonly answersByKey = new Map<string, StripeAnswer>();

  /** A later bill, made and voided by hand in the Stripe Dashboard: the plan stays paid. */
  voidLaterBill(id: string): void {
    const subscription = this.subscriptions.get(id)!;
    subscription.invoice = {
      id: `${subscription.invoice.id}_later`,
      status: 'void',
      reason: 'manual',
    };
  }

  /** Runs `hook` once, when the next `operation` reaches Stripe and before it is handled. */
  before(operation: StripeOperation, hook: () => void | Promise<void>): void {
    this.beforeHooks.set(operation, hook);
  }

  /** Runs `hook` once, when the next `operation` took effect and before its answer leaves Stripe. */
  after(operation: StripeOperation, hook: () => void | Promise<void>): void {
    this.afterHooks.set(operation, hook);
  }

  /** The next `operation` answers 500 — `before` it did anything, or `after` it took effect. */
  failNext(operation: StripeOperation, when: 'before' | 'after'): void {
    this.failures.set(operation, when);
  }

  add(options: { status: string; invoiceStatus: string; priceId: string }): StandInSubscription {
    const subscription = {
      id: `sub_standIn${randomUUID().replaceAll('-', '')}`,
      status: options.status,
      priceId: options.priceId,
      quantity: 1,
      cancelAtPeriodEnd: false,
      organizationId: undefined,
      invoice: {
        id: `in_standIn${randomUUID().replaceAll('-', '')}`,
        status: options.invoiceStatus,
      },
    };
    this.subscriptions.set(subscription.id, subscription);
    return subscription;
  }

  /** The customer pays the first bill on the payment form (Stripe.js); a closed bill refuses. */
  payOnForm(subscriptionId: string): boolean {
    const subscription = this.subscriptions.get(subscriptionId)!;
    if (!VOIDABLE_STATUSES.has(subscription.invoice.status)) return false;
    subscription.invoice.status = 'paid';
    subscription.status = 'active';
    this.charges.push(subscription.invoice.id);
    return true;
  }

  /** The subscriptions that are on, or can still be paid. */
  live(): StandInSubscription[] {
    return [...this.subscriptions.values()].filter(({ status }) => !ENDED_STATUSES.has(status));
  }

  install(): void {
    const api = nock(STRIPE).persist();
    const subscriptionPath = /^\/v1\/subscriptions\/[^/]+$/;
    /** Answers one route: `id` is the path's third segment, the subscription or invoice id. */
    const answer =
      (
        operation: StripeOperation,
        handle: (id: string, form: StripeEncodedFlatForm) => StripeAnswer,
      ) =>
      async (request: Request): Promise<StripeAnswer> => {
        const id = new URL(request.url).pathname.split('/')[3] ?? '';
        const form = decodeStripeEncodedForm(await request.text());
        return this.respond({
          operation,
          key: request.headers.get('idempotency-key') ?? undefined,
          handle: () => handle(id, form),
        });
      };
    api
      .get(subscriptionPath)
      .query(true)
      .reply(answer('read', (id) => this.read(id)));
    api.delete(subscriptionPath).reply(answer('cancel', (id) => this.cancel(id)));
    api.post('/v1/customers').reply(answer('customer', () => [200, { id: 'cus_standIn' }]));
    api.post('/v1/subscriptions').reply(answer('create', (_id, form) => this.create(form)));
    api.post(subscriptionPath).reply(answer('update', (id, form) => this.update(id, form)));
    api.post(/^\/v1\/invoices\/[^/]+\/void$/).reply(answer('void', (id) => this.void(id)));
    api.post(/^\/v1\/invoices\/[^/]+\/pay$/).reply(answer('pay', (id) => this.pay(id)));
  }

  private async respond(options: {
    operation: StripeOperation;
    key: string | undefined;
    handle: () => StripeAnswer;
  }): Promise<StripeAnswer> {
    const { operation, key, handle } = options;
    this.calls.push(operation);
    await new Promise((resolve) => setTimeout(resolve, this.latencyMs));
    const hook = this.beforeHooks.get(operation);
    this.beforeHooks.delete(operation);
    await hook?.();
    const replayed = key === undefined ? undefined : this.answersByKey.get(key);
    if (replayed) return [replayed[0], replayed[1], { 'Idempotent-Replayed': 'true' }];
    const failure = this.failures.get(operation);
    this.failures.delete(operation);
    const handled = failure === 'before' ? outage() : handle();
    const answered = failure === 'after' ? outage() : handled;
    if (key !== undefined) this.answersByKey.set(key, answered);
    const afterHook = this.afterHooks.get(operation);
    this.afterHooks.delete(operation);
    await afterHook?.();
    return answered;
  }

  /** The subscription as Stripe answers it, with everything the billing code expands. */
  private toBody(subscription: StandInSubscription) {
    const now = Math.floor(Date.now() / 1000);
    return {
      id: subscription.id,
      object: 'subscription',
      status: subscription.status,
      cancel_at_period_end: subscription.cancelAtPeriodEnd,
      default_payment_method: null,
      default_source: null,
      metadata: { organization_id: subscription.organizationId },
      items: {
        object: 'list',
        data: [
          {
            id: `si_${subscription.id}`,
            object: 'subscription_item',
            quantity: subscription.quantity,
            current_period_start: now,
            current_period_end: now + 2_592_000,
            price: { id: subscription.priceId },
          },
        ],
      },
      customer: {
        id: 'cus_standIn',
        object: 'customer',
        default_source: null,
        invoice_settings: {
          default_payment_method: this.card && {
            id: 'pm_standIn',
            object: 'payment_method',
            card: { brand: this.card.brand, last4: this.card.last4 },
          },
        },
      },
      latest_invoice: {
        id: subscription.invoice.id,
        object: 'invoice',
        status: subscription.invoice.status,
        billing_reason: subscription.invoice.reason ?? 'subscription_create',
        hosted_invoice_url: 'https://invoice.stripe.com/i/acct_standIn/bill',
        confirmation_secret: {
          type: 'payment_intent',
          client_secret: `pi_${subscription.id}_secret_standIn`,
        },
      },
    };
  }

  private read(id: string): StripeAnswer {
    const subscription = this.subscriptions.get(id);
    return subscription ? [200, this.toBody(subscription)] : this.missing(id);
  }

  private missing(id: string): StripeAnswer {
    return [
      404,
      {
        error: {
          type: 'invalid_request_error',
          code: 'resource_missing',
          message: `No such subscription: '${id}'`,
        },
      },
    ];
  }

  private create(form: StripeEncodedFlatForm): StripeAnswer {
    const subscription = this.add({
      status: 'incomplete',
      invoiceStatus: 'open',
      priceId: form['items[0][price]']!,
    });
    subscription.quantity = Number(form['items[0][quantity]'] ?? 1);
    subscription.organizationId = form['metadata[organization_id]'];
    return [200, this.toBody(subscription)];
  }

  private update(id: string, form: StripeEncodedFlatForm): StripeAnswer {
    const subscription = this.subscriptions.get(id);
    if (!subscription || ENDED_STATUSES.has(subscription.status)) return this.missing(id);
    const priceId = form['items[0][price]'];
    if (priceId !== undefined) {
      if (subscription.status === 'incomplete') {
        return invalidRequest('This subscription is incomplete: its price cannot be changed.');
      }
      subscription.priceId = priceId;
    }
    if (form.cancel_at_period_end !== undefined) {
      subscription.cancelAtPeriodEnd = form.cancel_at_period_end === 'true';
    }
    return [200, this.toBody(subscription)];
  }

  private cancel(id: string): StripeAnswer {
    const subscription = this.subscriptions.get(id);
    if (!subscription) return this.missing(id);
    if (ENDED_STATUSES.has(subscription.status)) {
      return this.endedCancelError === 'resource_missing'
        ? this.missing(id)
        : invalidRequest('This subscription cannot be canceled.');
    }
    subscription.status = 'canceled';
    return [200, this.toBody(subscription)];
  }

  private void(invoiceId: string): StripeAnswer {
    const subscription = this.ownerOf(invoiceId);
    if (!VOIDABLE_STATUSES.has(subscription.invoice.status)) {
      return invalidRequest('You can only void an open or uncollectible invoice.');
    }
    subscription.invoice.status = 'void';
    if (subscription.status === 'incomplete') subscription.status = this.statusAfterVoid;
    return [200, { id: invoiceId, object: 'invoice', status: 'void' }];
  }

  private pay(invoiceId: string): StripeAnswer {
    const subscription = this.ownerOf(invoiceId);
    if (!VOIDABLE_STATUSES.has(subscription.invoice.status)) {
      return invalidRequest('Invoice is already paid');
    }
    if (this.card?.declineCode) {
      return [
        402,
        {
          error: {
            type: 'card_error',
            code: 'card_declined',
            decline_code: this.card.declineCode,
            message: 'Your card was declined.',
          },
        },
      ];
    }
    subscription.invoice.status = 'paid';
    subscription.status = 'active';
    this.charges.push(invoiceId);
    return [200, { id: invoiceId, object: 'invoice', status: 'paid', hosted_invoice_url: null }];
  }

  private ownerOf(invoiceId: string): StandInSubscription {
    return [...this.subscriptions.values()].find(({ invoice }) => invoice.id === invoiceId)!;
  }
}
