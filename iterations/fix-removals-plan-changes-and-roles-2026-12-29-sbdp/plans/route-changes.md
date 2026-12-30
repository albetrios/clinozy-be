# fix-removals-plan-changes-and-roles-2026-12-29-sbdp — route changes

Iteration `fix-removals-plan-changes-and-roles-2026-12-29-sbdp` · MODE initial (Baseline `none`, [RP1](decisions.md)) · Intake mode `brief` ·
Intake hash `32771d1d0864` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Roles | 1 | 2 | 0 |
| Billing | 0 | 5 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | NEW | PATCH | `/api/v1/tenancy/organization/roles/{role_id}/permissions` | roles · update | change some of a role's permissions | `BRIEF.md:10` | as proposed |
| RC-2 | CHANGED — saves of one role run one after the other | PUT | `/api/v1/tenancy/organization/roles/{role_id}/permissions` | roles · update | replace a role's permissions | `BRIEF.md:10` | as proposed |
| RC-3 | CHANGED — one optional field, `billing_cycle`; an unpaid plan is replaced | POST | `/api/v1/billing/subscriptions/{subscription_id}/change-plan` | subscription · manage | change the plan | `BRIEF.md:15` | as proposed |
| RC-4 | CHANGED — an unpaid plan whose bill got paid is refused | POST | `/api/v1/billing/subscriptions/{subscription_id}/cancel` | subscription · manage | cancel the plan | `BRIEF.md:15` | as proposed |
| RC-5 | CHANGED — one more answer field, `payment_received` | GET | `/api/v1/billing/subscriptions/{subscription_id}/payment-setup` | as today | read the payment set-up | `BRIEF.md:12` | as proposed |
| RC-6 | CHANGED — one more answer field, `card` | POST | `/api/v1/billing/subscriptions/{subscription_id}/retry-payment` | subscription · manage | pay the overdue bill again | `BRIEF.md:13` | as proposed |
| RC-7 | CHANGED — an unpaid plan is refused | POST | `/api/v1/billing/subscriptions/{subscription_id}/resume` | subscription · manage | resume the plan | [RP18](decisions.md) | as proposed |
| RC-8 | CHANGED — a reason on its refusal | DELETE | `/api/v1/tenancy/organization/roles/{role_id}` | roles · delete | delete a role | [RP19](decisions.md) | as proposed |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-2 | replace permissions | behaviour | two at once can both rewrite the list | one after the other | RP5 |
| RC-3 | plan change | input, behaviour | an unpaid plan answers "Invalid input" | the unpaid one is closed and the picked one started, in one operation; the answer is the new plan | RP7 – RP9 |
| RC-4 | cancel | behaviour | an unpaid plan is ended whatever Stripe says | a plan whose bill got paid is kept and says so | RP8 |
| RC-5 | payment set-up | answer | a form for a bill already paid | says the payment was received, with nothing to pay | RP11 |
| RC-6 | payment retry | answer | "declined", no card named | the card that was tried: brand and last four | bug 38 |
| RC-3, RC-4 | plan change, cancel | input | — | optional `only_if_unpaid`: a plan that got paid meanwhile is kept, `409` | RP14 |
| RC-7 | resume | behaviour | accepted for an unpaid plan | `422 subscription_not_paid_yet` | RP18 |
| RC-8 | role delete | answer, behaviour | a `409` without a reason; could miss a member who joined while it waited | `role_has_members`; sees them | RP19 |
