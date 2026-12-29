# fix-lane-five-edge-cases-2026-12-29-yrxc — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-five-edge-cases-2026-12-29-yrxc` (type `fix`, topic `lane-five-edge-cases`) |
| Mode | initial — Baseline `none` ([LF1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `dd8ce4b3d9cf` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-five-edge-cases` ([LF2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-five-edge-cases-2026-12-29-yrxc/` — the screens of bugs 51, 52, 54 and bugs 7, 64, 86, 90, 92 |

## 2. Goal and scope

**Goal.** Medicines sell at the right price, and stock is shown where it can be sold and never lost.

**In scope:** bugs 51, 52, 54, 55, 56 on the server, everywhere the same cause reaches, and the old records.
**Out of scope:** `BRIEF.md` › Out of scope; bugs 7, 64, 86, 90, 92 have no server part.

## 3. Locked decisions

- [LF5, LF9, LF10, LF11, LF13, LF14](plans/decisions.md) — what each fix does.
- [LF3](plans/decisions.md) push policy; [LF17](plans/decisions.md) route review final; [LF18](plans/decisions.md) approved.

## 4. Features and order

1. `lane-five-medicines` (flow) — [story](plans/features/lane-five-medicines/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 51: the discount by batch; the leftover ones (BC1, BC2, BC4) | feature | — | `/be-build-requirement` | A-1, A-3 | Claude | done |
| 2 | Bugs 52, 54: a deleted maker is none; levels count what sells (BC2, BC3) | feature | — | `/be-build-requirement` | A-4, A-5 | Claude | done |
| 3 | Bug 55: stock brings its medicine back; units received (BC1, BC5) | feature | — | `/be-build-requirement`, `be-i18n-message-guard` | A-7 – A-9 | Claude | done |
| 4 | Bug 56: a kept batch's supplier (BC3) | feature | — | `/be-build-requirement` | A-10 | Claude | done |
| 5 | Repair of stock in deleted medicines (BC6) | feature | 3 | `be-db-migration-maintainer` | A-11 | Claude | done |
| 6 | Every card's steps on the running app; reviews, gates | flow | 1–5 | `be-kickoff-iteration` › Close | A-1 – A-11 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.discount-by-batch`, `operations.discount-remove-leftover`, `operations.deleted-maker-is-none`, `operations.stock-level-sellable`, `operations.kept-batch-supplier` | [requirements/operations.md](plans/requirements/operations.md) |
| `data.stock-in-live-medicine`, `data.received-units`, `data.old-stock-repaired` | [requirements/data.md](plans/requirements/data.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LF6, LF7, LF8, LF12, LF15, LF16](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the medical integration suites, the unit tests beside the changed
files and the cards' steps on the running app. Tests are the ones the change can reach (`pnpm test:select`).
