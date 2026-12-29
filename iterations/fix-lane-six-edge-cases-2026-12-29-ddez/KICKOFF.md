# fix-lane-six-edge-cases-2026-12-29-ddez — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-six-edge-cases-2026-12-29-ddez` (type `fix`, topic `lane-six-edge-cases`) |
| Mode | initial — Baseline `none` ([LS1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `70cc70cb1635` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-six-edge-cases` ([LS2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-six-edge-cases-2026-12-29-ddez/` — bug 80 and the website side of 12, 33, 34, 38 |

## 2. Goal and scope

**Goal.** Tasks tell the right people the right work, and every visit holds its doctor's time and its status.

**In scope:** bugs 12, 28, 33, 34, 37, 38, 50 on the server, and the walk-ins bug 37 left wrong. **Out of scope:** `BRIEF.md` ›
Out of scope; bug 80 has no server side.

## 3. Locked decisions

- [LS4–LS10, LS12–LS18](plans/decisions.md) — how each fix works.
- [LS3](plans/decisions.md) push policy; [LS19](plans/decisions.md) old data; [LS21](plans/decisions.md) route review final; [LS22](plans/decisions.md) approved.

## 4. Features and order

1. `lane-six-visits` (flow) — [story](plans/features/lane-six-visits/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | The two columns and the repair (DB-1, DB-2, LS19) | feature | — | `be-db-migration-maintainer` | A-9 | Claude | in progress |
| 2 | Bug 12: the reason of a task (RC-1 – RC-3) | feature | — | `/be-build-requirement` | A-1 | Claude | in progress |
| 3 | Bugs 28, 50: when a task closes and opens (RC-10 – RC-14, WK-1) | feature | 1 | `/be-build-requirement` | A-2, A-3 | Claude | in progress |
| 4 | Bugs 33, 34, 37, 38: the booking rules (RC-4 – RC-9) | feature | 1 | `/be-build-requirement` | A-4 – A-7 | Claude | in progress |
| 5 | Acceptance on the running app, reviews, gates | flow | 1–4 | `be-kickoff-iteration` › Close | A-1 – A-9 | Claude | in progress |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.task-reason` | [requirements/access.md](plans/requirements/access.md) |
| `background.call-back-follows-record`, `background.finished-stays-finished` | [requirements/background.md](plans/requirements/background.md) |
| `data.old-visits-repaired` | [requirements/data.md](plans/requirements/data.md) |
| `operations.active-doctor`, `operations.undo-restores-status`, `operations.moved-walk-in` | [requirements/operations.md](plans/requirements/operations.md) |
| `quality.far-date` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LS11, LS20](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the visit edge-case and repair integration suites and on the running
app. The tests are chosen by the selection rules; the change touches `src/shared/locales`, so the selection decides whether
the full suite runs once at Close.
