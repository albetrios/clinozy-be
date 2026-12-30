# Clinozy API — final routes, sub-domain by sub-domain (fix-removals-plan-changes-and-roles-2026-12-29-sbdp)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([RP12](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `d7af0a3` on branch `fix/removals-plan-changes-and-roles`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md).

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Role permissions | `tenancy/sub-domains/member-roles/member-role-permission/` | 1 new, 2 changed | roles | **final (rev 2, confirmed 2026-12-29)** |
| 2 | Subscriptions | `billing/sub-domains/subscription/` | 0 new, 5 changed | plans, Stripe | **final (rev 2, confirmed 2026-12-29)** |

App total: **1 route added, 0 removed**; no permission code added.

---

## 1. Role permissions — final (rev 2, confirmed 2026-12-29)

### 1.1 Decisions

RP4 – RP6, RP15, RP19 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

Unchanged.

### 1.4 Permissions

Unchanged: `role:update`, and every code of the role before and after.

### 1.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 1 | PATCH | `/tenancy/organization/roles/{role_id}/permissions` | new: `add_permission_codes` and `remove_permission_codes` (at least one code, no code in both); a code already there, or already gone, is no error; answers the role's whole list, like the `GET` |
| 2 | PUT | `/tenancy/organization/roles/{role_id}/permissions` | the same contract; saves of one role wait for each other |
| 8 | DELETE | `/tenancy/organization/roles/{role_id}` | its "somebody still holds it" `409` carries `role_has_members`; it waits for a save of the role ([RP19](decisions.md)) |

---

## 2. Subscriptions — final (rev 2, confirmed 2026-12-29)

### 2.1 Decisions

RP7 – RP11, RP14, RP16 – RP18 in [decisions.md](decisions.md).

### 2.2 Open questions

None blocking; AMBER default RP11.

### 2.3 Tables and relations

Unchanged.

### 2.4 Permissions

Unchanged.

### 2.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 3 | POST | `/billing/subscriptions/{subscription_id}/change-plan` | optional `billing_cycle` (`monthly`, `yearly`). While the plan is `INCOMPLETE`: its bill is closed, it is ended and a new one started; the answer is the new subscription, with its own id. `409 subscription_payment_received` when the bill got paid. On any other status another cycle is `422 billing_cycle_fixed`. Optional `only_if_unpaid`: with `true`, a plan no longer unpaid is `409 subscription_payment_received` ([RP14](decisions.md)) |
| 4 | POST | `/billing/subscriptions/{subscription_id}/cancel` | an `INCOMPLETE` plan whose bill got paid: `409 subscription_payment_received`, nothing ended; the same optional `only_if_unpaid` |
| 5 | GET | `/billing/subscriptions/{subscription_id}/payment-setup` | `payment_received` (boolean): `true` with a `null` secret when the bill of an `INCOMPLETE` plan is paid at Stripe |
| 6 | POST | `/billing/subscriptions/{subscription_id}/retry-payment` | `card`: `{ brand, last4 }` of the card that was tried, or `null` |
| 7 | POST | `/billing/subscriptions/{subscription_id}/resume` | an `INCOMPLETE` plan: `422 subscription_not_paid_yet` ([RP18](decisions.md)) |
