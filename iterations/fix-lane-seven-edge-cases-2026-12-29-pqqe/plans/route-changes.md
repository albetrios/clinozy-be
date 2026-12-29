# fix-lane-seven-edge-cases-2026-12-29-pqqe — route changes

Iteration `fix-lane-seven-edge-cases-2026-12-29-pqqe` · MODE initial (Baseline `none`, [LS1](decisions.md)) · Intake mode `brief` ·
Intake hash `dddb629ce397` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Branches | 0 | 1 | 0 |
| Membership preferences | 0 | 2 | 0 |
| Branch-scoped reads | 0 | every one | 0 |

| # | Change | Method | Path | Access | Operation | Source |
| --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — takes `membership_ids`; refuses a close with coming visits | PATCH | `/api/v1/app/branches/{branch_id}` | branch · update | change a branch | `BRIEF.md:8–9` |
| RC-2 | CHANGED — answers open branches only | GET, PATCH | `/api/v1/app/memberships/me/preferences` | as today | read and save my preferences | `BRIEF.md:7` |
| RC-3 | CHANGED — a closed branch's records stay visible to who works there | GET | every branch-scoped record (`appointments`, `tasks`, `leads`, `invoices`, `payments`, `day-closes`, `medical-sales`, a contact's lead and visits, credit notes) | as today | read | `BRIEF.md:8` |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | branch change | body | the team only by `PUT …/members`, a second request | `membership_ids`, in the same transaction | LS11, LS12 |
| RC-1 | branch change | behaviour | closes with booked patients, silently | `409 branch_has_coming_visits` | LS5, LS6, LS9 |
| RC-2 | preferences | answer | a closed branch, for whoever reads every branch | open branches only | LS10 |
| RC-3 | branch-scoped reads | behaviour | a member's records vanish when their branch closes | they stay | LS7, LS8 |
