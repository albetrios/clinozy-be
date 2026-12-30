`src/domains/app/sub-domains/patients/`

# Patient

Parent: [app](../../app.overview.md)

## Purpose

The patient file — the clinical side of a contact (launch ROUTE #133 — routes-final §7): consents,
allergies, usual doctor, home branch, status, and everything the clinic records about the person's
care, in the nested sub-domains below. **The person lives on the contact** (P1, P2): the file carries
`contact_id` only (P3); the timeline is the contact's activity (P8, M10).

## Layout

| File / folder | Role |
| --- | --- |
| `patients.schema.ts` | `app.patients` — one live file per contact (`idx_patients_organization_contact_unique`), the counter, the K8 usual doctor, RLS on the organization (never purged, P7) |
| `patients.constants.ts` | types, statuses, conversion, the clinical-list limits, the patient file's one body-part list (TR8), `PT` |
| `patients.{dto,validator,serializer,types}.ts` | request shapes (a contact or an inline new one), the list's `q` (`PT-0412`, `#412`, the contact's text), the response, the export row |
| `patients.rules.ts` | one file per contact, the usual doctor on the contact's team; the shared patient-file helpers — the same-patient visit and session checks (TR3), the organization's today, the `system` entry in the contact's activity (M10) |
| `patients.repository.ts` / `.service.ts` / `.controller.ts` / `.routes.ts` | routes 1–7: the inline contact through the contacts service, the export with the contact's name and number |
| `patient-clinical-notes/` | 7.B — clinical notes, never edited (routes 8–12) |
| `patient-prescriptions/` | 7.C — prescriptions, the pharmacy queue, approval (routes 13–20) |
| `prescription-kits/` | 7.D — a doctor's own reusable lines (routes 21–26) |
| `patient-diagnoses/` | 7.E — the diagnosis catalogue (routes 27–32) |
| `patient-images/` | 7.F — photos in three albums (routes 33–38) |
| `patient-reports/` | 7.G — lab, scan, consent reports (routes 39–44) |
| `patient-treatments/` | 7.H — treatment sessions, reversed never deleted (routes 45–50) |
| `patient-check-ins/` | 7.I — how the patient is doing, the next offerings in the plan (routes 51–56) |
| `patient-reviews/` | 7.J — reviews the patient gave (routes 57–62) |
| `patient-feedback-actions/` | 7.K — what was done about a check-in or a review (routes 63–64, under their parent) |
| `patient-offerings/` | 7.L — what the patient bought, spent by treatments (routes 65–67) |
| `patient-offering-suggestions/` | 7.M — the plan (routes 68–73) |
| `patient-ideas/` | 7.N — ideas from history, by the prototype's rules (route 74) |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/patients` | `patient:read` |
| `GET /app/patients/exports` | `patient:export` (+ `patient:read`) |
| `POST /app/patients` (for a contact, or with a new one — `contact` needs `contact:create`) | `patient:create` |
| `GET /app/patients/{patient_id}` | `patient:read` |
| `PATCH /app/patients/{patient_id}` | `patient:update` |
| `DELETE /app/patients/{patient_id}` | `patient:delete` |
| `POST /app/patients/{patient_id}/restore` | `patient:delete` |

## Key invariants

- **One live file per contact (P1):** a second is a 409 `contact_is_patient` naming the one there —
  on create and restore; the partial unique index backs it up.
- **Opened at check-in (P10, A14):** a check-in of a contact without a file opens one (home branch
  and doctor from the visit, `lead_id` the lead), not converted — the first treatment converts (P4).
- **What was bought follows the person:** a file opened (create, check-in) or restored takes the
  bought offerings of the contact's deleted files; a contact names the file removed last
  (`removed_patient_id`) so the client can offer to bring it back.
- **Never purged (P7):** soft delete only; out of `APP_RECORD_TABLES`; every table pointing at a
  patient does so `ON DELETE RESTRICT`.
- **Links stay inside the clinic (B2-5):** the file's contact, home branch and lead, and each
  clinical record's patient, visit, treatment, bought session, offering, check-in, review, invoice
  line or diagnosis, are composite keys `(organization_id, <column>)` → `(organization_id, id)`; the
  database refuses a link to another clinic's record (`20261101101100_tenant_composite_foreign_keys.sql`).
- **The clinical gates (P14):** clinical notes, photos and reports are read with
  `patient:clinical_record:read` and written with `patient:update` and it; a private photo also
  needs `patient:private_album:read` (P23). A note's words inside a plan idea or a plan row's
  `reason` need `patient:clinical_record:read` as well. Deleting or restoring a clinical note, photo, report or
  check-in also needs `patient:delete` — Owner and Admin, like every other delete (D12, B1-2).
- **Clinical records are never purged (G2-4):** the visit, clinical notes, diagnoses,
  prescriptions, photos, reports, check-ins and the treatment plan are kept for good once deleted —
  `APP_RECORD_KEPT_TABLES`, out of the purge like the file itself; the clinic's
  `deleted_record_purge_days` does not apply to them.
- **No known allergies (PF11):** an empty `allergies` says nobody asked; `has_no_known_allergies` says
  somebody did and there is none. The two never stand together: an allergy written clears it, `true`
  beside an allergy (sent or stored) is a 400 on it, and `chk_patients_has_no_known_allergies` backs it up.
- **Medical details unless clinical (launch D83 (3)):** a file's `allergies`, `has_no_known_allergies`,
  `contraindications` and `notes` are `null` on every answer (the list, the file, the create / change / restore
  answers; the export's cells blank) unless the caller holds `patient:clinical_record:read`,
  `patient:update` or `patient_prescription:read` — the controller's `hiddenFields` (any of the
  codes), the mechanism the offerings' `min_price` uses. The Accountant and Marketing see the name
  and the contact. The same list (`PATIENT_MEDICAL_DETAIL_READERS`, `patients.constants.ts`) hides
  a check-in's `context`, `followed_note`, `current_state` and `next_plan`, a session's `remark`,
  and keeps a check-in's activity entry out of other callers' streams, and its words out of the task they
  open (B1-1).
- **Reviews have their own codes (launch D83 (4)):** `patient_review:create` · `update` · `delete`
  gate the review writes (7.J), so Marketing logs reviews without `patient:update`.
- **Tenant isolation:** ENABLE + FORCE RLS on the organization GUC; not branch-scoped (P6).
