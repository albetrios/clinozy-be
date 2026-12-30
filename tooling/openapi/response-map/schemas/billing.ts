/** Billing resource schemas. */
// ── Plan ──
export const planSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    name: { type: 'string' },
    description: { type: 'string', nullable: true },
    price_monthly: { type: 'string' },
    price_yearly: { type: 'string', nullable: true },
    billing_cycles: { type: 'array', items: { type: 'string', enum: ['monthly', 'yearly'] } },
    currency: { type: 'string' },
    is_active: { type: 'boolean' },
    created_at: { type: 'string', format: 'date-time' },
    updated_at: { type: 'string', format: 'date-time' },
  },
};

export const planExample = {
  id: 'pln_j5h8t3rwy6m1k9n2a1b2c',
  name: 'Pro',
  description: 'For growing teams that need more power and flexibility',
  price_monthly: '29.00',
  price_yearly: '290.00',
  billing_cycles: ['monthly', 'yearly'],
  currency: 'USD',
  is_active: true,
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
};

// ── Subscription ──
export const subscriptionSchema = {
  type: 'object',
  properties: {
    id: { type: 'string' },
    organization_id: { type: 'string' },
    plan_id: { type: 'string' },
    status: {
      type: 'string',
      enum: ['TRIALING', 'ACTIVE', 'PAST_DUE', 'CANCELED', 'PAUSED'],
      description: 'Possible values: TRIALING | ACTIVE | PAST_DUE | CANCELED | PAUSED',
      example: 'TRIALING',
    },
    billing_cycle: {
      type: 'string',
      enum: ['monthly', 'yearly'],
      description: 'Possible values: monthly | yearly',
      example: 'monthly',
    },
    current_period_start: { type: 'string', format: 'date-time' },
    current_period_end: { type: 'string', format: 'date-time' },
    cancel_at_period_end: { type: 'boolean' },
    trial_end: { type: 'string', format: 'date-time', nullable: true },
    created_at: { type: 'string', format: 'date-time' },
    updated_at: { type: 'string', format: 'date-time' },
  },
};

export const subscriptionExample = {
  id: 'sub_w1r4x9k3m7n2p5q8a1b2c',
  organization_id: 'org_k7x9m2pqr4w8n1v3a1b2c',
  plan_id: 'pln_j5h8t3rwy6m1k9n2a1b2c',
  status: 'ACTIVE',
  billing_cycle: 'monthly',
  current_period_start: '2026-02-01T00:00:00.000Z',
  current_period_end: '2026-03-01T00:00:00.000Z',
  cancel_at_period_end: false,
  trial_end: null,
  created_at: '2026-01-15T10:30:00.000Z',
  updated_at: '2026-02-01T00:00:00.000Z',
};

// ── Payment method (a card — Stripe-proxied, routes-final § 8.C.6) ──
export const paymentMethodSchema = {
  type: 'object',
  properties: {
    id: { type: 'string', description: "Stripe's card id (`pm_…`)." },
    brand: { type: 'string' },
    last4: { type: 'string' },
    exp_month: { type: 'integer' },
    exp_year: { type: 'integer' },
    is_default: { type: 'boolean' },
  },
};

export const paymentMethodExample = {
  id: 'pm_1QExampleCardA1b2C3d4',
  brand: 'visa',
  last4: '4242',
  exp_month: 12,
  exp_year: 2030,
  is_default: true,
};

// ── Payment retry ──
export const paymentRetrySchema = {
  type: 'object',
  description:
    "How the retry of the past-due subscription's latest invoice went — `paid`, `failed` and `requires_action` are all a 200.",
  properties: {
    status: {
      type: 'string',
      enum: ['paid', 'failed', 'requires_action'],
      description:
        '`paid`: the invoice is paid (or already was — nothing charged); `failed`: the card was refused or no card is on file; `requires_action`: the card holder must confirm the payment (3-D Secure) on `next_action_url`.',
    },
    invoice_id: {
      type: 'string',
      description: "Stripe's invoice id (`in_…`), as `GET /billing/invoices` shows it.",
    },
    next_action_url: {
      type: 'string',
      format: 'uri',
      nullable: true,
      description: "Stripe's hosted invoice page when `requires_action`; else null.",
    },
    failure_message: {
      type: 'string',
      description:
        'Present only when `failed`: why, translated into the request language (never Stripe’s own text).',
    },
    card: {
      type: 'object',
      nullable: true,
      description: 'The card that was tried; null when none was or it is not known.',
      properties: { brand: { type: 'string' }, last4: { type: 'string' } },
      required: ['brand', 'last4'],
    },
  },
  required: ['status', 'invoice_id', 'next_action_url', 'card'],
};

export const paymentRetryExample = {
  status: 'requires_action',
  invoice_id: 'in_1Q2w3E4r5T6y7U8i9O0p',
  next_action_url: 'https://invoice.stripe.com/i/acct_example/test_example',
  card: { brand: 'visa', last4: '4242' },
};

// ── Payment set-up (the first payment of an INCOMPLETE subscription) ──
export const paymentSetupSchema = {
  type: 'object',
  properties: {
    client_secret: {
      type: 'string',
      nullable: true,
      description:
        'What Stripe.js confirms the first payment with; null when nothing is to be paid.',
    },
    payment_received: {
      type: 'boolean',
      description:
        'True, with a null `client_secret`, once the bill of an INCOMPLETE subscription is paid at Stripe: the status turns when Stripe’s event lands.',
    },
  },
  required: ['client_secret', 'payment_received'],
};

export const paymentSetupExample = {
  client_secret: null,
  payment_received: true,
};

// ── Stripe webhook acknowledgement (protocol-owned 200) ──
// ── Plan access (owner decision D3: read-only mode for unpaid clinics) ──
export const planAccessSchema = {
  type: 'object',
  description:
    'Whether the clinic may still write in the clinic rooms. `active`: a paid plan (always for a personal organization, and for every organization while read-only mode is off). `grace`: no paid plan, writes allowed until `grace_ends_at`. `read_only`: no paid plan since `grace_ends_at` — every POST / PUT / PATCH / DELETE under /api/v1/app/ answers 403 with `error.reason` `organization_read_only`; reads, billing, auth, user, tenancy and upload stay open.',
  properties: {
    state: {
      type: 'string',
      enum: ['active', 'grace', 'read_only'],
      description: 'Possible values: active | grace | read_only',
      example: 'grace',
    },
    grace_ends_at: {
      type: 'string',
      format: 'date-time',
      nullable: true,
      description:
        'When the grace ends (`grace`) or ended, i.e. when read-only began (`read_only`); null when `active`.',
    },
  },
  required: ['state', 'grace_ends_at'],
};

export const planAccessExample = {
  state: 'grace',
  grace_ends_at: '2026-10-31T09:30:00.000Z',
};

export const webhookReceivedSchema = {
  type: 'object',
  properties: { received: { type: 'boolean' } },
};

export const webhookReceivedExample = { received: true };
