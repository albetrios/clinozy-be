# Clinozy API — final routes, sub-domain by sub-domain (fix-patient-file-edge-cases-2026-12-30-dkxv)

**Route review final — 2026-12-30.** Every sub-domain is confirmed ([PF17](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `02e1897` on branch `fix/patient-file-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Patients | `app/sub-domains/patients/` | 0 new, 4 changed | — | **final (rev 1, confirmed 2026-12-30)** |
| 2 | Uploads | `upload/` | 0 new, 1 changed | — | **final (rev 1, confirmed 2026-12-30)** |
| 3 | Invoices | `app/sub-domains/billing/invoices/` | 0 new, 1 changed | — | **final (rev 1, confirmed 2026-12-30)** |

Total: **0 routes added, 0 removed**; one column; no permission changes.

---

## 1. Patients — final (rev 1, confirmed 2026-12-30)

### 1.1 Decisions

PF7, PF11, PF12 in [decisions.md](decisions.md).

### 1.2 Open questions

None.

### 1.3 Tables and relations

`app.patients` + `has_no_known_allergies` boolean, not null, default false, with a check: not true while `allergies` holds an item.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 1.6 Objects returned

A patient: `has_no_known_allergies`, hidden (null) exactly where `allergies` is. A saved check-in: `held_offering_ids`, the asked treatments the plan already held, on the create answer only.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/app/patients/{patient_id}/check-ins` | Save a check-in **(changed)** | as today | as today |
| 2 | POST | `/app/patients` | New patient **(changed)** | as today | as today |
| 3 | PATCH | `/app/patients/{patient_id}` | Edit patient **(changed)** | as today | as today |
| 4 | GET | `/app/patients/{patient_id}` | Read (list and export alike) **(changed)** | as today | — |

### 1.8 Request details

`has_no_known_allergies` is optional. A non-empty `allergies` without it clears it; the two together are a 400 on `has_no_known_allergies`. `true` alone while the stored list holds an allergy is refused the same way.

### 1.9 Errors

As today, and `400` on `has_no_known_allergies` as above; `409 record_changed` for a second person's save, as today.

### 1.10 Rules worth knowing

- A plan line holds its treatment while planned, next time, or accepted and not fully billed: one shared rule.
- The plan of a patient is changed by one save at a time.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `patient-check-ins.repository.ts`, `patient-offering-suggestions.repository.ts`: the shared rule; what was held is answered |
| BC2 | `patients.*`, one migration: the new field |

### 1.12 Nested sub-domains

None.

## 2. Uploads — final (rev 1, confirmed 2026-12-30)

### 2.1 Decisions

PF9 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

Unchanged.

### 2.4 Permissions

Unchanged.

### 2.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 2.6 Objects returned

Unchanged.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/uploads` | Start an upload **(changed: `.jfif`)** | as today | as today |

### 2.8 Request details

`file_name` may end in `.jfif` for `image/jpeg`.

### 2.9 Errors

As today.

### 2.10 Rules worth knowing

- The content is still checked: a text file named .jpg or .jfif is refused.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC3 | `upload-content-type.util.ts`: the ending |

### 2.12 Nested sub-domains

None.

## 3. Invoices — final (rev 1, confirmed 2026-12-30)

### 3.1 Decisions

PF15, PF16 in [decisions.md](decisions.md).

### 3.2 Open questions

None.

### 3.3 Tables and relations

Unchanged.

### 3.4 Permissions

Unchanged.

### 3.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 3.6 Objects returned

`meta.covers_every_branch`: true when the caller sees the bills of every branch of the clinic, closed ones too.

### 3.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/app/invoices` | List **(changed: `meta`)** | as today | — |

### 3.8 Request details

Unchanged.

### 3.9 Errors

As today.

### 3.10 Rules worth knowing

- No amount or count of another branch is ever answered.

### 3.11 Code changes

| # | Change |
| --- | --- |
| BC4 | `invoices.service.ts` and the list's meta: the flag |

### 3.12 Nested sub-domains

None.
