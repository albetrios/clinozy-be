# fix-day-close-and-bill-form-2026-12-30-xgbp — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-day-close-and-bill-form-2026-12-30-xgbp` (type `fix`, topic `day-close-and-bill-form`) |
| Mode | initial — Baseline `none` ([DC1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-30 |
| Intake hash | `48b4a270e1bd` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-30 |
| Branch | `fix/day-close-and-bill-form` ([DC1](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-day-close-and-bill-form-2026-12-30-xgbp/` — the bill form, the prints, the money pages, Day close |

## 2. Goal and scope

**Goal.** A day's cash adds up whoever works and whenever the job runs, and a bill prints as it was made.

**In scope:** the server's half of bugs 76, 77, 79 (none — the path exists), 80, 81 and 82. **Out of scope:** `BRIEF.md` › Out of scope; 74, 75 and 78 are the website's.

## 3. Locked decisions

[DC2 – DC11](plans/decisions.md) — what each fix does; [DC12](plans/decisions.md) route review final and approved.

## 4. Features and order

1. `day-close-and-bill-form` (flow) — [story](plans/features/day-close-and-bill-form/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Day-close events keep their figures; the kind `carried` (stage 1) | table | — | `/be-build-requirement`, `be-db-migration-maintainer` | A-8, A-9 | Claude | done |
| 2 | Bug 80: the close checks the expected cash seen (RC-1) | feature | 1 | `/be-build-requirement` | A-7 | Claude | done |
| 3 | Bug 81: reopen today and yesterday; a day of grace; figures on each close (RC-2 – RC-4, WC-1) | feature | 1 | `/be-build-requirement`, `be-workers-events` | A-8, A-9 | Claude | done |
| 4 | Bug 77: a carried opening follows a later close (WC-1) | feature | 1, 3 | `/be-build-requirement`, `be-workers-events` | A-4 | Claude | done |
| 5 | Invoices keep the GSTIN (stage 2) | table | — | `/be-build-requirement`, `be-db-migration-maintainer` | A-3 | Claude | done |
| 6 | Bug 76: a paper's branch and the bill's GSTIN (RC-5 – RC-9) | feature | 5 | `/be-build-requirement` | A-3 | Claude | done |
| 7 | Bug 79: the undo path proven (no change) | feature | — | `/be-build-requirement` | A-6 | Claude | done |
| 8 | The cards' steps on the running app; reviews and gates | flow | 1 – 7 | `be-kickoff-iteration` › Close | A-3 – A-9 | Claude | done |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.close-figures`, `data.carried-opening`, `data.bill-gstin` | [requirements/data.md](plans/requirements/data.md) |
| `access.reopen-window`, `access.branch-print` | [requirements/access.md](plans/requirements/access.md) |
| `operations.close-on-seen-cash`, `operations.undo-give-back` | [requirements/operations.md](plans/requirements/operations.md) |
| `background.day-close-auto-close` | [requirements/background.md](plans/requirements/background.md) |
| `quality.close-concurrency`, `quality.past-records` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion is traced to `BRIEF.md` and proven by an integration suite over the app routes (two real writes at the same moment for
the concurrency rules) and by the cards' own steps on the running app. The plan touches migrations and a worker, not the escalation
list's shared code; the Close runs what the change can reach.
