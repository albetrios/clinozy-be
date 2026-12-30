`src/domains/billing/sub-domains/subscription/`

# Subscription

Parent: [billing](../../billing.overview.md)

## Purpose

The organization's active subscription record. One row per organization, bound to a Stripe customer and Stripe subscription. State changes always flow Stripe webhook → service → DB; we never write subscription state to DB without a Stripe-confirmed webhook behind it.

## Key invariants

- **One subscription per organization**: enforced at the service layer; concurrent create attempts resolve to a single Stripe subscription via the forwarded idempotency key.
- **State changes are Stripe-driven**: `subscriptions.status` only transitions in response to a webhook event whose `event.created_at` is newer than the row's last update.
- **Stale-event rejection**: out-of-order webhooks are rejected so state cannot roll backward.
- **Network I/O outside RLS contexts**: Stripe API calls run **outside** `withAppDatabaseContext`. The service interleaves: `withAppDatabaseContext(read)` → Stripe call → `withAppDatabaseContext(write)`.
- **Retained mutable state (not an immutable ledger)** (audit-#B2): subscription rows are updated in place as status transitions (Stripe syncs, cancel/resume, plan changes, seat counts) and are never soft- or hard-deleted — cancellation transitions to `canceled` and the row stays for forensic + invoice-history value. DB-level append-only enforcement (as on `audit.logs`) is intentionally NOT applied, because in-place status transitions are the table's purpose; immutability is scoped to the monotonic `last_stripe_event_created_at` watermark that blocks stale/out-of-order events, not to the row as a whole.

## Lifecycle

```mermaid
stateDiagram-v2
  [*] --> trialing: created with trial
  [*] --> active: created without trial
  trialing --> active: trial ends, payment succeeds
  active --> past_due: invoice.payment_failed
  past_due --> active: invoice.paid
  past_due --> canceled: Stripe gives up dunning
  active --> canceled: customer cancels
  canceled --> [*]
```

## Seats (REQ-4)

- The public subscription response carries `seats_total` (the plan's `included_seats`, or the Free ceiling while unpaid or past dunning grace; `null` = unlimited) and `seats_used` (count of ACTIVE + INVITED memberships, resolved cross-domain via the tenancy membership service).
- **Seat enforcement** lives in tenancy's `MembershipService.create`: it calls back into `SubscriptionService.reserveSeatCeilingForMemberAdd` (a `SELECT ... FOR UPDATE` on the active subscription row) and rejects the add with `409 seat_limit_reached` when `used >= ceiling`. No-op when the organization has no active subscription or the plan is unlimited.
- **Billed from the first invoice.** Create passes the organization's ACTIVE + INVITED count (at least 1) as the Stripe `quantity`; a member who joins between that read and the commit is reconciled by the seat sync enqueued after the create.
- **Stripe quantity sync** is out-of-band: every operation that moves the ACTIVE + INVITED count enqueues a `subscription-seat-sync` job (`queues/` + `workers/`); the worker pushes the member count to Stripe (`updateSubscriptionQuantity`) and persists `subscriptions.seats`. The `customer.subscription.updated` webhook also reconciles `seats` from the Stripe item quantity. A Stripe outage never fails member management.
- **One seat sync per organization at a time.** The enqueue deduplicates on `seat-sync-<organization>` with `keepLastIfActive` (`subscriptionSeatSyncDeduplication`): while the organization's job waits, further changes add nothing (it has not read the count yet); while it runs, the latest change is kept and runs once after it. Without it two replicas could sync one organization at once and the run that read the older count could finish last, leaving Stripe on the wrong quantity.
- **Hourly seat reconcile** (`subscription-seat-reconcile`, a repeatable job on the seat-sync queue run by the seat-sync worker — no worker or connection budget of its own): one read across tenants under the retention maintenance context (`findSeatReconcileCandidates`) finds (1) Stripe-backed subscriptions whose synced `seats` differs from the seats in use — a lost enqueue — and re-enqueues their seat sync, and (2) TEAM organizations without a paid entitlement holding more ACTIVE members than the Free allowance, and logs them by public id (`subscription-seat-reconcile.entitlement_lapsed`).
- **Losing the entitlement keeps the team.** When a Stripe event leaves the subscription cancelled, expired, paused or never paid, `logEntitlementLossAfterCommit` logs `billing.entitlement_lost` once the event commits, and the hourly reconcile logs the dunning grace's end (which has no event). No member is suspended: until 2026-10-17 both paths suspended the most recently joined non-owner members down to the Free plan's `included_seats`, which locked a clinic's staff out with a bare 404 (owner decision D3: a grace period, then read-only, replaces it — see **Plan access** below). Only an owner's own plan downgrade (`changePlan`) still suspends members past the new plan's ceiling.
- **Plan changes run one at a time per subscription** (`withRedisLock` on `billing:subscription:change-plan:<subscription>`, shared with the cancel of an unpaid plan; contention → `409 subscription_change_in_progress`) and never write `current_period_start` / `current_period_end` — the billing period is Stripe's, synced by the webhook.
- **Compensation only for a failed write.** Create cancels the just-created Stripe subscription only when the local insert fails; a failure after the commit never cancels a subscription the organization now has, and when the webhook's `.created` inserted the row first the create returns that row, whichever unique index Postgres names. The webhook inserts use `createUnlessProviderSubscriptionExists` (`ON CONFLICT DO NOTHING` on that index), so a lost race returns `null` without aborting the event's transaction.
  - The operations that move it: member add, member remove, leave-organization, change-plan, **suspend / reactivate** (SUSPENDED does not occupy a seat, so crossing that line in either direction counts), and **invitation revoke** (an INVITED membership holds a seat). The last two used to be silent, which left Stripe billing a suspended seat until some unrelated member change happened to reconcile it.
  - The one definition of "occupies a seat" is `SEAT_CONSUMING_MEMBERSHIP_STATUSES` in tenancy's `membership.types.ts`, used by both the `seats_used` count query and the status-transition check — keeping those apart is what let the suspend path drift.
- **Cross-domain DI**: membership↔subscription is a true cycle (billing reads `seats_used` from tenancy; tenancy enforces the limit via billing), broken by late-wiring `SubscriptionService` into `MembershipService.wireSeatEnforcement` in the composition root. `MembershipInvitationService.wireSeatQuantitySync` takes the enqueue half of the same port, for revoke.

## A plan that is not paid yet

- **Changing it replaces it.** Stripe refuses a new price on an `incomplete` subscription, so `changePlan` on an `INCOMPLETE` Stripe-backed row ends the old subscription and creates a new one, in one request: the answer is the new subscription, with its own id. `billing_cycle` (`monthly` / `yearly`) is taken here, else the cycle stays; on any other status another cycle is `422 billing_cycle_fixed`.
- **The bill is closed first.** `PaymentProvider.endUnpaidSubscription` reads the subscription, voids its open invoice, reads again and cancels only what is still there: voiding the first invoice already turns an `incomplete` subscription `incomplete_expired` ([Stripe](https://docs.stripe.com/billing/invoices/subscription)). A step that fails is settled by a read, not by the shape of Stripe's error. Stripe voids only an unpaid invoice, while its cancel has no such guard: the void is what keeps a payment that lands at the same moment. Paid → `409 subscription_payment_received`, nothing changed here or at Stripe. The cancel of an `INCOMPLETE` row goes the same way.
- **`only_if_unpaid`** (optional, change-plan and cancel) covers the payment whose webhook landed just before the click: the row read inside the lock is no longer `INCOMPLETE`, and the answer is the same `409` instead of changing, or setting to end, the paid plan.
- **Checked before anything ends**: the plan, its cycle and its Stripe price. The plan and cycle it already has answer the subscription as it is while its bill can still be paid — an open payment form keeps working — and start it afresh when it cannot.
- **Safe to repeat.** No step carries the client's idempotency key (a replayed answer could hide a payment); each request starts from what Stripe has now. Stripe failing before the old one ended → `503`, the row unchanged, send it again. **The creation failing after it ended leaves the clinic without a plan**: `POST /billing/subscriptions` works, and the old id answers `422`.
- **Locks**: the change lock, then the organization's creation lock (a busy one refuses before anything ended); a create takes only the second, so they cannot deadlock. The second of two people reads the row again and gets `422` (it ended), or `409` when the wait runs out. Both are renewed while the work runs, however slow Stripe is (the reads, the void and the cancel are bounded to 10 s each); a crashed holder leaves them for 30 seconds. Should a lock lapse, `idx_subscriptions_org` still keeps one live row, and the loser's Stripe subscription is cancelled.
- **A void first bill is never a payment.** (A later bill voided by hand says nothing: the first was paid.) Should Stripe turn such a subscription `active` all the same, `payment-setup` answers `payment_received: false`, a repeat ends it, and the webhook does not turn the row on.
- **Resume is refused** while unpaid (`422 subscription_not_paid_yet`): nothing is scheduled to end, and moving the watermark would drop the event of a payment made a moment before.
- **Late webhooks of the ended subscription** match only its own row, by `provider_subscription_id`, and that row is terminal: they change nothing.
- **`GET …/payment-setup`** answers `payment_received: true` with a `null` secret once Stripe has the payment of an `INCOMPLETE` row. It writes no status: that stays the webhook's.

## Plan access (read-only mode for unpaid clinics, D3)

- **What it is.** `SubscriptionService.getPlanAccess({ organizationPublicId })` answers `active`, `grace` (no paid plan, writes allowed until `graceEndsAt`) or `read_only` (no paid plan since `graceEndsAt`). `GET /auth/me/context` and both organization switches carry it as `active_organization.plan_access` (`{ state, grace_ends_at }`, `serializePlanAccess`); `assertOrganizationWritable` turns `read_only` into 403 `organization_read_only` (`errors:organizationReadOnly`), and the app domain runs it as one `preHandler` on every write under `/api/v1/app/` (`app-plan-access.ts`).
- **Behind `BILLING_READ_ONLY_ENFORCED`** (static default `false`, until clinics can pay in ₹). Off, every organization is `active` and nothing is read.
- **The decision** (`resolvePlanAccess` in `subscription-entitlement.util.ts`, pure): PERSONAL → `active`. A paid entitlement (`holdsPaidEntitlement`: ACTIVE / TRIALING on a plan priced above zero — `isPaidPlan` — or dunning still inside its grace; the same `requiresFreeSeatCeiling` the seat ceiling uses) → `active`. Otherwise the grace ends at `current_period_end + BILLING_DUNNING_GRACE_DAYS` for a lapsed paid subscription, or at `created_at + NEW_ORGANIZATION_TRIAL_DAYS` (14) for a clinic that never paid (no subscription, or the Free plan); up to that instant `grace`, after it `read_only`.
- **One query** (`SubscriptionRepository.findPlanAccessSubject`): the organization LEFT JOIN its subscriptions LEFT JOIN the plan, live row first then newest, `LIMIT 1`, under the organization's own context — inside `GET /auth/me/context` it shares that call's transaction. No cache: the read is indexed and a write already costs more.
- **Nothing is stored and nobody is suspended**: paying (an ACTIVE paid row) lifts read-only on the next request. Billing, auth, user, tenancy and upload never check it.

## Cards

- **Cards live only in Stripe** — no table. `GET /billing/payment-methods` lists the customer's cards with `is_default`; `DELETE /billing/payment-methods/{payment_method_id}` detaches one; `POST …/{payment_method_id}/default` (`X-Idempotency-Key`) sets the customer's `invoice_settings.default_payment_method` and the live Stripe subscription's `default_payment_method`, then answers the cards.
- **`{payment_method_id}` is Stripe's `pm_…` id** — a non-entity path parameter, shape-checked by `paymentMethodIdParamsDto` (`PAYMENT_METHOD_ID_PATTERN`; a malformed id is a `400`) and ownership-checked against the organization's customer (`retrieveStripePaymentMethod`: no customer, no such card and another customer's card all answer the same `404`).
- **The card a paid plan is charged to stays**: with a Stripe subscription in `CARD_REQUIRED_SUBSCRIPTION_STATUSES` (`ACTIVE`, `PAST_DUE`, `UNPAID`, `TRIALING`), removing the only card or the default one is `409 default_card_in_use` — Stripe does not move the default to another card, so the next renewal would have nothing to charge. The two card changes run one at a time per organization (a Redis lock).
- **The default is the subscription's card, else the customer's** — Stripe's own order (`retrieveStripeDefaultPaymentMethodId`). The card that pays the first invoice becomes the subscription's default (`save_default_payment_method: on_subscription` on create; Stripe leaves it off unless asked).
- Team organizations only (`422` on a personal one); audit `billing.payment_method.delete` / `.set_default` (WARNING, brand and last four digits only).

## Payment retry

- **The route**: `POST /billing/subscriptions/{subscription_id}/retry-payment` — no body, `X-Idempotency-Key` required, `subscription:manage`, team only (`422` on a personal organization, before the lookup).
- **Allowed while `PAST_DUE` or `UNPAID`** (`PAYMENT_RETRY_SUBSCRIPTION_STATUSES`); any other status is `409 subscription_not_past_due`.
- **Which invoice**: the Stripe subscription's `latest_invoice` — two Stripe calls outside any database context (`retrieveStripeSubscriptionLatestInvoice`, then `payStripeInvoice` with no `payment_method`, so Stripe charges the default card), the client key forwarded as `invoice-pay:<organization>:<key>`. `open` or `uncollectible` is paid; `paid` answers `paid` with nothing charged; none, `draft` or `void`, or no Stripe subscription at all, is `409 no_open_invoice`.
- **One at a time per subscription** (a Redis lock around the read and the charge): of two people pressing Pay now at once the second reads the invoice paid and charges nothing; a charge that outlasts the wait is `409 payment_in_progress`. An invoice paid elsewhere between the read and the charge answers `paid` too.
- **Outcomes, not errors**: `{ status, invoice_id, next_action_url, card, failure_message? }` — `paid`; `failed` when the card is refused or none is on file (then nothing is charged), with a translated `failure_message` (`errors:paymentRetryFailed.*` — Stripe's own text never reaches the client); `requires_action` when the card holder must authenticate (3-D Secure), with `next_action_url` = Stripe's hosted invoice page. `card` (`brand`, `last4`) is the card that was tried: the one in Stripe's error, else the default that is charged; `null` when nothing was charged or it is not known. The 3-D Secure answer follows Stripe's documentation; it is not yet confirmed against a live 3-D Secure test card.
- **Nothing is written locally**: Stripe's next `customer.subscription.updated` moves the status to `ACTIVE` through the webhook. Audit `billing.subscription.retry_payment` (`invoice_id`, `outcome`). The same key replays the first answer, so a new try after `failed` needs a new key.

## Events

- Emits: none — subscription state transitions are persisted directly from Stripe webhook events; no in-process domain events are published.

## External integrations

- **Stripe** — wrapped by [src/infrastructure/payment/stripe.client.ts](src/infrastructure/payment/stripe.client.ts) with circuit breaker + Sentry instrumentation.

## Failure modes

- **Stripe API failure on a user-initiated mutation (`create` / `cancel` / `resume`)** → the provider adapter is **fail-closed**: it logs and throws `ServiceUnavailableError` (503, `errors:paymentProviderUnavailable`) *before* any local write, so subscription state in DB is unchanged (no row created, no `cancel_at_period_end` / `status` flip). The Stripe webhook reconciles once Stripe recovers.
- **Stripe `Idempotency-Key` reuse with different payload** → Stripe returns 400; we surface as 400 to the client.
- **Webhook event timestamp older than the row** → service rejects the change (logs at info), Stripe retry will eventually pass with the latest event.

## Policy constants

- `IDEMPOTENCY_RESPONSE_CACHE_TTL_SECONDS = 86 400`
