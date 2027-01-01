`src/domains/app/sub-domains/patients/patient-offerings/`

# Patient offering

Parent: [patients](../patients.overview.md)

## Purpose

What a patient bought — an offering's sessions and how long they last (launch ROUTE #135 —
routes-final 7.L, PK4–PK6, PK11). Table `app.patient_offerings` (was `app.patient_packages`).
Bought only by invoicing it (sub-domain 8); its sessions are spent only by treatments.

## Layout

| File | Role |
| --- | --- |
| `patient-offerings.schema.ts` | the table: sessions 0–999 with `0 ≤ used ≤ total`, `sessions_cancelled` (bug 145), `valid_until` (none = no expiry), `validity_days` and `sessions_per_unit` (what it was sold with), the tab and sessions-left indexes, RLS with the purge arm |
| `patient-offerings.constants.ts` | the derived statuses, the sessions limit |
| `patient-offerings.{dto,validator,serializer,types}.ts` | the change body, the list query (`status`, `offering_id`, `is_package`), `sessions_left`, `is_package`, `status` |
| `patient-offerings.rules.ts` | the change's checks (what was spent, the bill's date), the offering's name as its invoice line sold it (bug 130), whether it is a package, the expired status |
| `patient-offerings.sessions.ts` | bug 145: the package a refund's `cancel_sessions` names (a line of that bill) and the guarded cancel / give-back that follows its credit note |
| `patient-offerings.repository.ts` / `.service.ts` / `.controller.ts` / `.routes.ts` | routes 65–67 — no create, delete or restore of its own (PK4, PK6) |

## Routes

| Route | Gate |
| --- | --- |
| `GET /app/patients/{patient_id}/offerings` | `patient:read` |
| `GET …/offerings/{patient_offering_id}` | `patient:read` |
| `PATCH …/offerings/{patient_offering_id}` | `payment:update` |

## Key invariants

- **Bought only by invoicing (PK4):** the invoice service creates it for a `treatment`, `package`
  or `lhr` line (#136); it comes and goes with its invoice.
- **A package by its sale (fix-bill-save-and-contact-form BF8):** `is_package` = sold with more than
  one session (`sessions_per_unit` × its line's quantity) or holding more than one now, so one cut
  down to 1 stays a package. One condition, `isPackageCondition`, serves the list filter, every
  answer and the renewal idea. The trigger `trg_patient_offerings_sessions_per_unit` writes
  `sessions_per_unit` on an insert and when the row takes another offering, so the previous
  release's writes are right too. Null = not known: an old sale its records do not prove (BF19); then
  what it has and its line's units decide.
- **Sessions move only with treatments (PK5, TR7):** one guarded `sessions_used ± 1` per session
  recorded or reversed; `status` is derived — `active`, `used_up`, `expired` (the organization's
  today).
- **A refund can cancel sessions (bug 145, RC6, RC7):** money given back for the bill that sold a
  package — a credit note, a `give` credit settled on that bill — may send `cancel_sessions`; the
  package's `sessions_total` goes down and `sessions_cancelled` up in one guarded update (never below
  `sessions_used`, `409 sessions_in_use`), so a session on what is gone is the usual `409
  offering_used_up`. The credit note keeps the package and the count: its money taken back (the
  refund deleted or reversed) gives them back, brought back takes them again
  (`moveCreditNoteSessions`). No status of its own — a package cancelled in full reads 0 left and
  `used_up`; the website reads "Cancelled" from the count. Old packages read `sessions_cancelled` 0.
  `sessions_total + sessions_cancelled` stays within 999 (a PATCH or a bill's quantity past it is a
  400, B5b), so the refund can always be undone; a package raised before that rule is a `409
  sessions_over_limit` on the undo. A bill line whose package has cancelled sessions keeps its item
  and stays on the bill (`409 package_sessions_cancelled` — undo the refund first).
- **It follows the person:** opening a patient file, at the desk or at a check-in, and bringing one
  back move everything the person bought on their deleted files to it (`followPerson`), so paid
  sessions are never left on a deleted file; the clinical records stay where they were written.
  A session recorded on the deleted file is undone there: bring that file back first.
- **A change (PK6):** `sessions_total` never below `sessions_used`, `valid_until` never before the
  invoice's date.
