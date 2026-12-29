# fix-bill-save-and-contact-form-2026-12-29-fdxv — route changes

Iteration `fix-bill-save-and-contact-form-2026-12-29-fdxv` · MODE initial (Baseline `none`, [BF1](decisions.md)) · Intake mode `brief` ·
Intake hash `d961f60ec272` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Invoices | 0 | 3 | 0 |
| Patient offerings | 0 | 3 | 0 |
| Contacts | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source |
| --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — kept lines keep the sessions they sold | PATCH | `/api/v1/app/invoices/{invoice_id}` | payment · update | change a bill | `BRIEF.md:8` |
| RC-2 | CHANGED — as RC-1, nothing written | POST | `/api/v1/app/invoices/{invoice_id}/preview` | as today | preview a change | `BRIEF.md:8` |
| RC-3 | CHANGED — `is_package` says what was sold | GET | `/api/v1/app/patients/{patient_id}/offerings` | patient · read | list what a patient bought | `BRIEF.md:9` |
| RC-4 | CHANGED — as RC-3 | GET | `/api/v1/app/patients/{patient_id}/offerings/{patient_offering_id}` | patient · read | read one | `BRIEF.md:9` |
| RC-5 | CHANGED — as RC-3 in its answer | PATCH | `/api/v1/app/patients/{patient_id}/offerings/{patient_offering_id}` | payment · update | change sessions or validity | `BRIEF.md:9` |
| RC-6 | CHANGED — a preference may start with a number | POST | `/api/v1/app/contacts` | as today | add a contact | `BRIEF.md:11` |
| RC-8 | CHANGED — waits for a treatment spending one of its sessions | DELETE | `/api/v1/app/invoices/{invoice_id}` | payment · delete | delete a bill | [BF18](decisions.md) |
| RC-7 | CHANGED — as RC-6 | PATCH | `/api/v1/app/contacts/{contact_id}` | as today | change a contact | `BRIEF.md:11` |

Every other place that takes a contact's preferences (a new lead's person, a new patient's person, the list filter) follows RC-6.

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1, RC-2 | bill change, preview | behaviour | a line whose item sells no sessions today loses its package | the line keeps the sessions it sold | BF7 |
| RC-3 – RC-5 | bought offerings | output, filter | a package has more than one session now | a package was sold with, or has, more than one | BF8, BF9 |
| RC-6, RC-7 | contact writes | input | a preference starts with a letter | with a letter or a number | BF4 |
| RC-1, RC-2 | bill change, preview | behaviour, error | another quantity shares what is left; a unit taken away leaves at least 1 session | it moves what one unit was sold with; refused, `400 sessions_already_taken_off`, when fewer are left | BF17, BF21 |
| RC-8 | bill delete | behaviour | can delete a package as a treatment spends it | one of the two is refused | BF18 |
