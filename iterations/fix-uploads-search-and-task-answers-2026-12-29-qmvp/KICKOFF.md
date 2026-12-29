# fix-uploads-search-and-task-answers-2026-12-29-qmvp — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-uploads-search-and-task-answers-2026-12-29-qmvp` (type `fix`, topic `uploads-search-and-task-answers`) |
| Mode | initial — Baseline `none` ([UA1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `69a438b0dacd` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/uploads-search-and-task-answers` ([UA2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-uploads-search-and-task-answers-2026-12-29-qmvp/` — bugs 17 – 20 and the website's half of bug 16 |

## 2. Goal and scope

**Goal.** Whoever may add a file to a record can send it, and the patients bug 18 dropped from Tasks come back.

**In scope:** bug 16 on the server; the repair of the tasks bug 18 closed. **Out of scope:** `BRIEF.md` › Out of scope;
bugs 17 – 20 are the website's.

## 3. Locked decisions

- [UA4 – UA8](plans/decisions.md) — who may upload what. [UA9 – UA11](plans/decisions.md) — the repair.
- [UA3](plans/decisions.md) push policy; [UA12](plans/decisions.md) route review final; [UA13](plans/decisions.md) approved.

## 4. Features and order

1. `uploads-and-old-tasks` (flow) — [story](plans/features/uploads-and-old-tasks/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 16: the right to add a file to a record lets its holder upload and confirm it (RC-1, RC-2) | feature | — | `/be-build-requirement`, `be-route-schema-doc-guard` | A-1 – A-4 | Claude | done |
| 2 | Bug 18: the repair of the tasks closed with nothing booked | feature | — | `be-db-migration-maintainer` | A-12 | Claude | done |
| 3 | The cards' steps on the running app; reviews and gates | flow | 1, 2 | `be-kickoff-iteration` › Close | A-1 – A-4, A-12 | Claude | done |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.upload-with-record` | [requirements/access.md](plans/requirements/access.md) |
| `data.dropped-tasks-return` | [requirements/data.md](plans/requirements/data.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[UA8, UA11](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by an integration suite over the upload routes and one over the repair, the
unit tests beside the changed files, and the cards' own steps on the running app with real storage calls.
