# fix-leads-tasks-and-search-2027-01-01-fjry — coverage

## Coverage

| Source (file:line) | Item | Requirement | Feature | Acceptance | Status |
| --- | --- | --- | --- | --- | --- |
| `BRIEF.md:7` | bug 123 | `operations.lead-team-one-person`, `data.lead-join-bumps-version` | leads-tasks-and-search | A-1 | covered |
| `BRIEF.md:8` | bug 136 | `access.task-owner-can-open`, `background.rules-heal-owners` | leads-tasks-and-search | A-2 | covered |
| `BRIEF.md:9` | bug 137 | `operations.answer-after-rules-close` | leads-tasks-and-search | A-3 | covered (with clinozy-fe) |
| `BRIEF.md:10` | bug 143 | `data.task-done-timeline-line`, `access.task-line-for-task-readers` | leads-tasks-and-search | A-4 | covered (with clinozy-fe) |
| `BRIEF.md:11` | bug 167 | `operations.lead-undo-booked` | leads-tasks-and-search | A-5 | covered (with clinozy-fe) |
| `BRIEF.md:12` | bug 168 | `access.task-claim-is-lead-claim` | leads-tasks-and-search | A-6 | covered |
| `BRIEF.md:13` | bug 170 | `access.search-openable-only` | leads-tasks-and-search | A-7 | covered (with clinozy-fe) |
| `BRIEF.md:14` | bug 171 | `access.task-owner-can-open`, `notifications.tasks-moved`, `background.rules-heal-owners` | leads-tasks-and-search | A-8 | covered |
| `BRIEF.md:15` | bug 172 | — | — | A-9 | covered (clinozy-fe) |
| `BRIEF.md:16` | bug 175 | `quality.refusal-details` | leads-tasks-and-search | A-10 | covered (with clinozy-fe) |
| `BRIEF.md` › Out of scope | other bugs | — | — | — | out-of-scope ([LT1](decisions.md)) |
| `BRIEF.md` › Out of scope | tasks given to people who left before this change | `background.rules-heal-owners` | leads-tasks-and-search | A-8 | covered ([LT14](decisions.md)) |

## Reconciliation

Brief from scratch — nothing to reconcile. A-9 is the website's alone (clinozy-fe, same iteration); A-3, A-4, A-5, A-7 and
A-10 are shared.

## Delta

Initial (Baseline `none`).
