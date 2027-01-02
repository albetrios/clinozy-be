`src/domains/app/sub-domains/patients/patient-prescriptions/`

# Patient prescription

Parent: [patients](../patients.overview.md)

## Purpose

A doctor's prescription for a patient — a draft until a prescriber approves it, then final (launch
ROUTE #133 — routes-final 7.C, P15, P16, P27). Table `app.patient_prescriptions`.

## Layout

| File | Role |
| --- | --- |
| `patient-prescriptions.schema.ts` | the table: the counter (`RX-500`), the lines as `jsonb` (≤ 30), the K8 doctor and approver, `chk_patient_prescriptions_approved`, the pharmacy-queue index, RLS |
| `patient-prescriptions.constants.ts` | statuses, print languages, the line and text limits |
| `patient-prescriptions.{dto,validator,serializer,types}.ts` | the line shape shared with kits, the bodies, the list query (`q` the number, or the patient's name or mobile) |
| `patient-prescriptions.rules.ts` | live medicines on the lines (shared with kits), the visit, the follow-up not before the date, final once approved, the approver, the approval's `system` entry |
| `patient-prescriptions.repository.ts` / `.service.ts` / `.controller.ts` / `.routes.ts` | routes 13–20: the queue top-level, the rest nested under the patient |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/patient-prescriptions` (the pharmacy queue) | `patient_prescription:read` |
| `GET /app/patients/{patient_id}/prescriptions` | `patient_prescription:read` |
| `POST /app/patients/{patient_id}/prescriptions` | `patient_prescription:create` |
| `GET …/prescriptions/{patient_prescription_id}` | `patient_prescription:read` |
| `PATCH …/prescriptions/{patient_prescription_id}` (a draft) | `patient_prescription:update` |
| `POST …/prescriptions/{patient_prescription_id}/approve` | `patient_prescription:update` |
| `DELETE …/prescriptions/{patient_prescription_id}` (a draft) | `patient_prescription:delete` |
| `POST …/prescriptions/{patient_prescription_id}/restore` | `patient_prescription:delete` |

## Key invariants

- **Final once approved (P15):** `PATCH` and `DELETE` are a 409 `prescription_approved`; approving
  needs a line and records the caller's membership.
- **Lines name live medicines (P15):** a line's `medicine_id` that is no medicine of the organization is a
  400 on `items`; one deleted since is kept as an outside line with its written name (bug 97), so a repeat,
  a copy, a kit or a draft written before still saves.
- **Follow-up not before the date (bug 190):** `follow_up_date` is the prescription date or later (or
  none). A create, a change — the sent value of each date, else the stored one — and an approval of a
  draft saved before the rule are a 400 on `follow_up_date`.
- **Days are a number (`days`, 1–365):** apart from `remarks`, whose 200 letters are the note's own.
  A line written before has none and may start its remarks with them, in the writer's language
  ("7 days · with water", "7 दिन"); it is returned as it was written — the website reads both.
- **Live patients only:** a deleted patient's prescriptions leave the pharmacy queue with the file and
  come back with it.
- **The path's patient wins** over `?patient_id=` on the nested list (TR3, the kernel).
