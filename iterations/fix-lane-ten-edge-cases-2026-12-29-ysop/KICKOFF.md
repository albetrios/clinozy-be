# fix-lane-ten-edge-cases-2026-12-29-ysop — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-ten-edge-cases-2026-12-29-ysop` (type `fix`, topic `lane-ten-edge-cases`) |
| Mode | initial — Baseline `none` ([LT1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `4725642a3023` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-ten-edge-cases` ([LT2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-ten-edge-cases-2026-12-29-ysop/` — bugs 42, 98, 100 and the website side of 16, 41 |

## 2. Goal and scope

**Goal.** A clinic always has an owner who can open it, every member's role works, and settings say what happens.

**In scope:** bugs 13, 14, 15, 16, 41 on the server, and the records 13 and 15 left wrong. **Out of scope:** `BRIEF.md` ›
Out of scope; bugs 42, 98, 100 have no server side.

## 3. Locked decisions

- [LT4–LT10](plans/decisions.md) — how each fix works.
- [LT3](plans/decisions.md) push policy; [LT12](plans/decisions.md) old data; [LT15](plans/decisions.md) route review final; [LT16](plans/decisions.md) approved.

## 4. Features and order

1. `lane-ten-team` (flow) — [story](plans/features/lane-ten-team/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 13: the owner is an active member (BC1, BC7) | feature | — | `/be-build-requirement` | A-1 | Claude | planned |
| 2 | Bugs 14, 15: nobody holds a deleted role (BC2, BC3) | feature | 1 | `/be-build-requirement` | A-3, A-4 | Claude | planned |
| 3 | Bug 41: the switches show what is sent (BC5, BC6) | feature | — | `/be-build-requirement` | A-7, A-8 | Claude | planned |
| 4 | Bug 16: one limit for permission codes (BC4) | feature | — | `/be-build-requirement` | A-6 | Claude | planned |
| 5 | Repair of owners and roles | feature | 1, 2 | `be-db-migration-maintainer` | A-2, A-5 | Claude | planned |
| 6 | Acceptance on the running app, reviews, gates | flow | 1–5 | `be-kickoff-iteration` › Close | A-1 – A-12 | Claude | planned |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.owner-can-open`, `access.no-deleted-role`, `access.key-holds-the-list` | [requirements/access.md](plans/requirements/access.md) |
| `data.owners-repaired`, `data.roles-repaired` | [requirements/data.md](plans/requirements/data.md) |
| `notifications.real-state` | [requirements/notifications.md](plans/requirements/notifications.md) |
| `background.owner-never-suspended` | [requirements/background.md](plans/requirements/background.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LT13, LT14](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by integration suites that send both actions together, many times over, and
on the running app. The tests are chosen by the selection rules.
