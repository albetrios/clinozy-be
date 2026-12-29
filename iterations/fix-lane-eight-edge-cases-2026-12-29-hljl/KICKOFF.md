# fix-lane-eight-edge-cases-2026-12-29-hljl — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-eight-edge-cases-2026-12-29-hljl` (type `fix`, topic `lane-eight-edge-cases`) |
| Mode | initial — Baseline `none` ([LE1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `80a755a61329` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-eight-edge-cases` ([LE2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-eight-edge-cases-2026-12-29-hljl/` — bugs 60, 61, 87, 94, 95 and the website side of 53, 57, 58, 65 |

## 2. Goal and scope

**Goal.** Stock and refunds match the shelf and the bill, after every delivery, return, undo and use.

**In scope:** bugs 53, 57, 58, 59, 60, 63, 65 on the server, and the stock they left wrong. **Out of scope:** `BRIEF.md` ›
Out of scope; bugs 61, 87, 94, 95 have no server side.

## 3. Locked decisions

- [LE4–LE7, LE10, LE12, LE13](plans/decisions.md) — how each fix works.
- [LE3](plans/decisions.md) push policy; [LE14](plans/decisions.md) old data; [LE16](plans/decisions.md) route review final; [LE17](plans/decisions.md) approved.

## 4. Features and order

1. `lane-eight-stock` (flow) — [story](plans/features/lane-eight-stock/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 57, 58, 63: ordering and receiving medicines (BC1–BC3) | feature | — | `/be-build-requirement` | A-2, A-3, A-7 | Claude | done |
| 2 | Bugs 53, 65: returning packs of a sale (BC4) | feature | — | `/be-build-requirement` | A-1, A-8 | Claude | done |
| 3 | Bugs 59, 60, 63: clinic stock (BC5–BC7) | feature | 1 | `/be-build-requirement` | A-4, A-5, A-7 | Claude | done |
| 4 | Repair of the stock the bugs left wrong | feature | 3 | `be-db-migration-maintainer` | A-12 | Claude | done |
| 5 | Acceptance on the running app, reviews, gates | flow | 1–4 | `be-kickoff-iteration` › Close | A-1 – A-12 | Claude | in progress |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.exact-measure`, `data.batch-counts-packs`, `data.old-stock-repaired` | [requirements/data.md](plans/requirements/data.md) |
| `operations.return-adds-up`, `operations.free-only-delivery`, `operations.undo-gives-back-what-was-taken`, `operations.one-new-name`, `operations.free-pack-return` | [requirements/operations.md](plans/requirements/operations.md) |
| `quality.saveable-is-receivable` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LE8, LE9, LE11, LE15](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the stock edge-case and repair integration suites and on the running
app. The tests are chosen by the selection rules; the change touches `src/shared/locales`, so the selection decides whether
the full suite runs once at Close.
