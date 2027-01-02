# fix-leads-tasks-and-search-2027-01-01-fjry — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-leads-tasks-and-search-2027-01-01-fjry` (type `fix`, topic `leads-tasks-and-search`) |
| Mode | initial — Baseline `none` ([LT1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `273c0c051bf7` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/leads-tasks-and-search` ([LT2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-leads-tasks-and-search-2027-01-01-fjry/` — bugs 137, 143, 167, 170, 172 and the website's half of 123, 168, 175 |

## 2. Goal and scope

**Goal.** A lead keeps its team, a task goes only to someone who can open it, search finds every person a role may open,
a person's answer is kept, and a refusal speaks plainly.

**In scope:** bugs 123, 136, 168, 170, 171 and 175 on the server; the server's half of 137 and 143; a test for 167.
**Out of scope:** `BRIEF.md` › Out of scope; bug 172 and the screens are the website's.

## 3. Locked decisions

- [LT5 – LT8](plans/decisions.md) — a lead's team, one person at a time. [LT9 – LT16](plans/decisions.md) — who may own a task.
- [LT17, LT18](plans/decisions.md) — a task's claim is the lead's claim. [LT19, LT20](plans/decisions.md) — `details` on an error.
- [LT21 – LT25](plans/decisions.md) — Undo, search, the answer kept, the timeline line.
- [LT3](plans/decisions.md) push policy; [LT4](plans/decisions.md) parallel lanes; [LT26](plans/decisions.md) route review final.

## 4. Features and order

1. `leads-tasks-and-search` (flow) — [story](plans/features/leads-tasks-and-search/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S1 | Bugs 136, 171: one owner check; tasks move when their owner can no longer open them, and each rules run heals the rest; the clinic owner told (RC-5, RC-6, RC-8, RC-11 – RC-15) | feature | — | `/be-build-requirement`, `be-workers-events`, `be-i18n-message-guard` | A-2, A-8 | Claude | open |
| S5 | Bug 170: `is_openable` on the contact search (RC-9) | feature | — | `/be-build-requirement`, `be-route-schema-doc-guard` | A-7 | Claude | open |
| S2 | Bugs 123, 168, 175, and 167's test: one person added or removed; a task's claim is the lead's claim; `details` on a refusal (RC-1 – RC-4, RC-6) | feature | S1 | `/be-route-complete`, `be-api-contract-guard`, `be-i18n-message-guard` | A-1, A-5, A-6, A-10 | Claude | open |
| S3 | Bugs 137, 143: `record_saved`'s words; a timeline line when a person closes a task (RC-7, RC-10) | feature | S2 | `/be-build-requirement`, `be-tsdoc-export-guard` | A-3, A-4 | Claude | open |
| Close | The cards' steps on the running app; reviews and gates | flow | S1, S5, S2, S3 | `be-kickoff-iteration` › Close | A-1 – A-10 | Claude | open |

S1 and S5 run in parallel lanes; S2 waits for S1 (both change `tasks.rules.ts` and `errors.json`), S3 for S2
(`tasks.rules.ts`) ([LT4](plans/decisions.md)).

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.task-owner-can-open` | [requirements/access.md](plans/requirements/access.md) |
| `access.task-claim-is-lead-claim` | [requirements/access.md](plans/requirements/access.md) |
| `access.search-openable-only` | [requirements/access.md](plans/requirements/access.md) |
| `access.task-line-for-task-readers` | [requirements/access.md](plans/requirements/access.md) |
| `operations.lead-team-one-person` | [requirements/operations.md](plans/requirements/operations.md) |
| `operations.lead-undo-booked` | [requirements/operations.md](plans/requirements/operations.md) |
| `operations.answer-after-rules-close` | [requirements/operations.md](plans/requirements/operations.md) |
| `data.lead-join-bumps-version` | [requirements/data.md](plans/requirements/data.md) |
| `data.task-done-timeline-line` | [requirements/data.md](plans/requirements/data.md) |
| `background.rules-heal-owners` | [requirements/background.md](plans/requirements/background.md) |
| `notifications.tasks-moved` | [requirements/notifications.md](plans/requirements/notifications.md) |
| `quality.refusal-details` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by integration suites over tasks, leads, contacts and membership, the unit
tests beside the changed files, and the cards' own steps on the running app where the demo clinic allows them. A removed,
paused or role-changed member is proven by integration tests only, since the demo plan has one seat ([LT16](plans/decisions.md)).
Each row runs the tests its change can reach; the plan touches `src/shared/` (the error handler, `app.error.ts`, the error
texts), which is on the escalation list, so the full suite runs once at Close (`pnpm ci:local --selected` escalates), and
the Close writes the test report (`pnpm iteration:test-report`).
