# fix-lane-seven-edge-cases-2026-12-29-pqqe — route changes

Iteration `fix-lane-seven-edge-cases-2026-12-29-pqqe` · MODE initial (Baseline `none`, [LS1](decisions.md)) · Intake mode `brief` ·
Intake hash `dddb629ce397` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Branches | 0 | 1 | 0 |
| Membership preferences | 0 | 2 | 0 |
| Branch-scoped reads | 0 | every one | 0 |
| Appointments (added in the build, [LS17](decisions.md)–[LS20](decisions.md)) | 0 | 3 | 0 |
| Money at a closed branch (added by the reviews, [LS20](decisions.md)) | 0 | 10 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — takes `membership_ids`; refuses a close with coming visits | PATCH | `/api/v1/app/branches/{branch_id}` | branch · update | change a branch | `BRIEF.md:8–9` | yes |
| RC-2 | CHANGED — answers open branches only | GET, PATCH | `/api/v1/app/memberships/me/preferences` | as today | read and save my preferences | `BRIEF.md:7` | yes |
| RC-3 | CHANGED — a closed branch's records stay visible to who works there | GET | every branch-scoped record (`appointments`, `tasks`, `leads`, `invoices`, `payments`, `day-closes`, `medical-sales`, a contact's lead and visits, credit notes) | as today | read | `BRIEF.md:8` | yes |
| RC-4 | CHANGED — another branch is a move | PATCH | `/api/v1/app/appointments/{appointment_id}` | as today | move a visit | [LS17–LS19](decisions.md) | yes |
| RC-5 | CHANGED — a coming visit does not come back to a closed branch | POST | `/api/v1/app/appointments/{appointment_id}/restore`, `…/undo-check-in` | as today | restore, undo a check-in | [LS20](decisions.md) | yes |
| RC-6 | CHANGED — a closed branch's money stands without `branch:read` | PATCH, DELETE, POST | `/api/v1/app/invoices/{invoice_id}`, `/api/v1/app/payments/{payment_id}` and their `…/restore`; `/api/v1/app/medical-sales/{medical_sale_id}`, `…/returns`, `…/restore`; `/api/v1/app/day-closes/{day_close_id}/reopen` | as today | correct money | [LS20](decisions.md) | yes |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | branch change | body | the team only by `PUT …/members`, a second request | `membership_ids`, in the same transaction | LS11, LS12 |
| RC-1 | branch change | behaviour | closes with booked patients, silently | `409 branch_has_coming_visits` | LS5, LS6, LS9 |
| RC-2 | preferences | answer | a closed branch, for whoever reads every branch | open branches only | LS10 |
| RC-3 | branch-scoped reads | behaviour | a member's records vanish when their branch closes | they stay | LS7, LS8 |
| RC-4 | appointment change | behaviour | a Confirmed visit moved to another branch stays Confirmed; its tasks stay at the old one | Scheduled again, counted, messages start over, open tasks go along | LS17–LS19 |
| RC-5 | restore, undo check-in | behaviour | a coming visit comes back to a closed branch | `409 slot_closed` | LS9, LS20 |
| RC-6 | money at a closed branch | behaviour | a 404 for who works there | they read it; a change is a 400 on `branch_id` | LS20 |
