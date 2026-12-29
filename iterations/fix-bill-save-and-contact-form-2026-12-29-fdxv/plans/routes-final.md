# Clinozy API — final routes, sub-domain by sub-domain (fix-bill-save-and-contact-form-2026-12-29-fdxv)

**Route review final — 2026-12-29.** Both sub-domains are confirmed ([BF12](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `4a6e322` on branch `fix/bill-save-and-contact-form`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Bills and what they sold | `billing/invoices/`, `patients/patient-offerings/`, `patients/patient-ideas/` | 0 new, 6 changed | — | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Contacts | `contacts/` | 0 new, 2 changed | — | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; no field, permission or status changes.

---

## 1. Bills and what they sold — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

BF7–BF11, BF14–BF26 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

`app.patient_offerings.sessions_per_unit` — `smallint`, 1–999, null when not known (an old row its records do not prove, BF19); a trigger writes it when a row is inserted or takes another offering (its sessions over its line's quantity), so the previous release keeps it right too.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 1.6 Objects returned

Unchanged shapes.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PATCH | `/invoices/{invoice_id}` | Change a bill **(changed: kept lines)** | `payment:update` | as today |
| 2 | POST | `/invoices/{invoice_id}/preview` | Preview a change **(changed: kept lines)** | as today | as today |
| 3 | GET | `/patients/{patient_id}/offerings` | List **(changed: `is_package`)** | `patient:read` | as today |
| 4 | GET | `/patients/{patient_id}/offerings/{patient_offering_id}` | Read **(changed: `is_package`)** | `patient:read` | as today |
| 6 | DELETE | `/invoices/{invoice_id}` | Delete **(changed: waits for a treatment spending its session)** | `payment:delete` | as today |
| 5 | PATCH | `/patients/{patient_id}/offerings/{patient_offering_id}` | Change **(changed: `is_package`)** | `payment:update` | as today |

### 1.8 Request details

Unchanged.

### 1.9 Errors

One new reason: a 400 `sessions_already_taken_off` on `items/<n>` — `PATCH /invoices/{invoice_id}` and its preview (BF21).

### 1.10 Rules worth knowing

- A kept line's sessions never depend on its offering's category.
- `is_package` = `sessions_per_unit × quantity > 1` or `sessions_total > 1`, in one place the list filter, the serializer and the renewal idea share. Not known counts as one per unit.
- A changed quantity moves the sessions one unit was sold with (BF17) — not known: what the row has over its quantity.

### 1.11 Code changes

`sessionsOf`; the schema, repository, rules and serializer of patient offerings; the renewal idea; the column migration; the repair migration.

### 1.12 Nested sub-domains

None.

---

## 2. Contacts — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

BF4 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

The `CHECK` on `app.contacts.preference_tags` takes `^[a-z0-9][a-z0-9_]{1,39}$`, wider than before, so the previous release's writes still fit.

### 2.4 Permissions

Unchanged.

### 2.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 2.6 Objects returned

Unchanged shapes.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/contacts` | Add **(changed: `preference_tags`)** | as today | as today |
| 2 | PATCH | `/contacts/{contact_id}` | Change **(changed: `preference_tags`)** | as today | as today |

### 2.8 Request details

`preference_tags`: up to 12 keys of 2–40 small letters, digits and `_`, a letter or a digit first.

### 2.9 Errors

No new error.

### 2.10 Rules worth knowing

- Every stored tag still fits.

### 2.11 Code changes

`CONTACT_PREFERENCE_TAG_PATTERN`; its message is still true; the check migration.

### 2.12 Nested sub-domains

None.
