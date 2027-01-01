# Clinozy API — final routes, sub-domain by sub-domain (fix-notes-medical-store-and-day-close-2027-01-01-gmkt)

**Route review final — 2027-01-01.** Every sub-domain is confirmed ([SN10](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ebd8514` on branch `fix/notes-medical-store-and-day-close`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md).

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Patient prescriptions | `app/sub-domains/patients/patient-prescriptions/` | 0 new, 2 changed | contacts | **final (confirmed 2027-01-01)** |
| 2 | Medical sales | `app/sub-domains/medical/medical-sales/` | 0 new, 1 changed | invoices | **final (confirmed 2027-01-01)** |

App total: **0 routes added, 0 removed**; no permission code added; no table changed.

---

## 1. Patient prescriptions — final (confirmed 2027-01-01)

### 1.1 Decisions
SN4, SN5 in [decisions.md](decisions.md).
### 1.2 Open questions
None.
### 1.3 Tables and relations
Unchanged; the search reads `app.contacts.search_text` through `app.patients.contact_id`.
### 1.4 Permissions
Unchanged (`patient_prescription:read`).
### 1.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 1 | GET | `/api/v1/app/patient-prescriptions` | `q` also matches the patient's name or mobile (RC-1) |
| 2 | GET | `/api/v1/app/patients/{patient_id}/prescriptions` | the same `q` (RC-2) |

## 2. Medical sales — final (confirmed 2027-01-01)

### 2.1 Decisions
SN6, SN7 in [decisions.md](decisions.md).
### 2.2 Open questions
None.
### 2.3 Tables and relations
Unchanged.
### 2.4 Permissions
Unchanged (`medicine:read`).
### 2.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 1 | GET | `/api/v1/app/medical-sales/dues` | answer `meta.summary { customer_count, due_total }` (RC-3) |
