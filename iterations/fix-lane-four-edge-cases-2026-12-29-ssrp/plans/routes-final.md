# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-four-edge-cases-2026-12-29-ssrp)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LF20](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `b22efe0` on branch `fix/lane-four-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Patients and what is nested in them | `patients/` | 0 new, 9 changed | contacts, invoices, appointments | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Contacts | `contacts/` | 0 new, 2 changed | patients | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; two fields added on a contact; no permission changes.

---

## 1. Patients — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LF4 – LF9, LF11 – LF17 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER defaults LF7, LF8, LF11, LF13, LF14.

### 1.3 Tables and relations

Unchanged. `patient_offerings.patient_id` moves to the person's live file.

### 1.4 Permissions

No new code. `patient:clinical_record:read` now also gates an idea's words and a plan line's `reason`.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`, `204` on delete.

### 1.6 Objects returned

- Idea: `reason` is "From the doctor's notes" for `source` `note` and `history` without `patient:clinical_record:read`.
- Plan line: `reason` is `null` without it.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/patients/{patient_id}/offering-ideas` | Ideas **(changed: words, fit)** | `patient:read` | |
| 2 | GET, POST, PATCH, restore | `/patients/{patient_id}/offering-suggestions…` | The plan **(changed: `reason`, one line)** | as today | as today |
| 3 | POST | `/patients` | Add **(changed: holds what was bought)** | `patient:create` | req |
| 4 | POST | `/patients/{patient_id}/restore` | Bring back **(changed: as 3)** | `patient:delete` | req |
| 5 | POST | `/appointments/{appointment_id}/check-in` | Check in **(changed: as 3)** | as today | req |
| 6 | GET | `/patient-prescriptions` | Queue **(changed: live patients)** | `patient_prescription:read` | |
| 7 | GET | `/patient-treatments` | Every session **(changed: live patients)** | `patient_treatment:read` | |
| 8 | POST | `/patients/{patient_id}/treatments` | Record **(changed: number)** | `patient_treatment:create` | req |
| 9 | POST | `/patients/{patient_id}/check-ins` | Log **(changed: one line)** | `patient:update` | req |

### 1.8 Request details

Unchanged.

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 2 | 409 `suggestion_exists` | the service is in the plan — now also when added at the same moment, or when more of a fully billed line is asked for |
| 2 | 403 `field_permission_required` | a stored `reason` changed without `patient:clinical_record:read` |

### 1.10 Rules worth knowing

- What a person bought is always on their live file; the clinical records stay on the file they were written in.
- A session's number is the count of used sessions unless a live session has it, then the lowest free one.
- An idea reads whole words; a hair-removal service never answers hair fall.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `patient-ideas/`: the caller's right to the words; the vocabularies |
| BC2 | `patient-offering-suggestions/`: `reason` hidden; the plan checked while the patient is held |
| BC3 | `patient-check-ins/`: the same hold before planning next offerings |
| BC4 | `patient-treatments/`: a free session number, used by a record and by a bill |
| BC5 | `patient-prescriptions/`, `patient-treatments/`, `../base-record.repository.ts`: a list of live patients' rows |
| BC6 | `patients.rules.ts`, `patient-offerings/`, `appointments.rules.ts`: what was bought follows the person |

### 1.12 Nested sub-domains

`patient-ideas`, `patient-offering-suggestions`, `patient-check-ins`, `patient-treatments`, `patient-prescriptions`,
`patient-offerings` — covered above; none is new.

---

## 2. Contacts — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

LF8, LF10.

### 2.2 Open questions

None blocking.

### 2.3 Tables and relations · 2.4 Permissions · 2.5 Common · 2.8 Request details

Unchanged.

### 2.6 Objects returned

A contact adds `removed_patient_id` and `removed_patient_number`: the deleted patient file last removed, when the person has
no live one and the caller holds `patient:read`; `null` otherwise.

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/contacts`, `/contacts/{contact_id}` | Read **(changed: two fields)** | `contact:read` | |
| 2 | DELETE | `/contacts/{contact_id}` | Remove **(changed: refusal)** | `contact:delete` | |

### 2.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 2 | 409 `contact_in_use` | a deleted file of theirs still holds unused sessions |

### 2.10 Rules worth knowing

- A person with sessions to use stays in the contacts.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC7 | `contacts.repository.ts`, `contacts.rules.ts`, the serializer and types |
