# fix-lane-four-edge-cases-2026-12-29-ssrp — route changes

Iteration `fix-lane-four-edge-cases-2026-12-29-ssrp` · MODE initial (Baseline `none`, [LF1](decisions.md)) · Intake mode `brief` ·
Intake hash `b16ce30f0aab` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Patients | 0 | 8 | 0 |
| Contacts | 0 | 2 | 0 |
| Appointments | 0 | 1 | 0 |
| Invoices | 0 | 1 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — the words of a note only for who may read notes | GET | `/api/v1/app/patients/{patient_id}/offering-ideas` | patients · view | ideas from history | `BRIEF.md:9`, `:11` | as proposed — `da72408`, `9c933ad` |
| RC-2 | CHANGED — `reason` hidden likewise; one line per service | GET, POST, PATCH, restore | `/api/v1/app/patients/{patient_id}/offering-suggestions…` | as today | the plan | `BRIEF.md:9`, `:14` | as proposed, plus a 403 on a blind change of `reason` — `da72408`, `9c933ad` |
| RC-3 | CHANGED — holds what the person bought before | POST | `/api/v1/app/patients` | patients · create | add a patient | `BRIEF.md:10` | as proposed — `da72408` |
| RC-4 | CHANGED — as RC-3 | POST | `/api/v1/app/patients/{patient_id}/restore` | patients · delete | bring a file back | `BRIEF.md:10` | as proposed — `da72408` |
| RC-5 | CHANGED — the file it opens, as RC-3 | POST | `/api/v1/app/appointments/{appointment_id}/check-in` | appointments · update | check in | `BRIEF.md:10` | as proposed — `da72408` |
| RC-6 | CHANGED — names the person's deleted file | GET | `/api/v1/app/contacts, /api/v1/app/contacts/{contact_id}` | contacts · view (the file: patients · view) | find a person | `BRIEF.md:10` | as proposed — `da72408` |
| RC-7 | CHANGED — refused while a deleted file holds unused sessions | DELETE | `/api/v1/app/contacts/{contact_id}` | contacts · delete | remove a person | `BRIEF.md:10` | as proposed — `da72408` |
| RC-8 | CHANGED — no deleted patient's rows | GET | `/api/v1/app/patient-prescriptions` | prescriptions · view | prescriptions to fill | `BRIEF.md:12` | as proposed — `da72408` |
| RC-9 | CHANGED — as RC-8 | GET | `/api/v1/app/patient-treatments` | treatments · view | every session | `BRIEF.md:12` | as proposed — `da72408` |
| RC-10 | CHANGED — a free session number | POST | `/api/v1/app/patients/{patient_id}/treatments` | treatments · create | record a session | `BRIEF.md:13` | as proposed — `da72408` |
| RC-11 | CHANGED — as RC-10, for sessions a bill links | POST, PATCH | `/api/v1/app/invoices…` | payments · create, update | bill a session | `BRIEF.md:13` | as proposed — `da72408` |
| RC-12 | CHANGED — a service already in the plan is skipped, also at the same moment | POST | `/api/v1/app/patients/{patient_id}/check-ins` | patients · update | log a check-in | `BRIEF.md:14` | as proposed — `da72408` |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | ideas | output | the note's sentence in `reason` for anyone with patient access; the first hair or laser service for hair fall | "From the doctor's notes" without the notes' code; the service that fits | LF4, LF12 – LF14 |
| RC-2 | plan lines | output, behaviour | `reason` for anyone with patient access; adds at once all saved | `null` without the notes' code; one saved, the rest refused | LF5, LF17 |
| RC-3 – RC-5 | a file opened or restored | behaviour | starts with nothing bought | holds what the person bought | LF6 |
| RC-6 | a contact | output | names the live file only | also `removed_patient_id`, `removed_patient_number` when there is no live file | LF8 |
| RC-7 | a contact's delete | behaviour | removed, the sessions with them | refused, `contact_in_use` | LF10 |
| RC-8, RC-9 | clinic-wide lists | output | a deleted patient's rows too | live patients only | LF15 |
| RC-10, RC-11 | a session | output | the count, even when taken | the count, else the lowest free number | LF16 |
| RC-12 | a check-in's next offerings | behaviour | doubled by an add at the same moment | planned once | LF17 |
