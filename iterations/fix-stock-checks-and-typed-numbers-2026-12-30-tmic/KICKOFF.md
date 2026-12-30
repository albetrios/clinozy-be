# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-stock-checks-and-typed-numbers-2026-12-30-tmic` (type `fix`, topic `stock-checks-and-typed-numbers`) |
| Mode | initial — Baseline `none` ([SN1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-30 |
| Intake hash | `4eca1f3fa7fe` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-30 |
| Branch | `fix/stock-checks-and-typed-numbers` ([SN2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-stock-checks-and-typed-numbers-2026-12-30-tmic/` — bugs 52, 53, 55, 57 and 59, and the website's half of 51, 54, 60 and 61 |

## 2. Goal and scope

**Goal.** A count never undoes a use, an old bill keeps its names, and people are found by what is typed.

**In scope:** bugs 51, 54, 56, 58, 60 and 61 on the server. **Out of scope:** `BRIEF.md` › Out of scope; the other bugs are the website's.

## 3. Locked decisions

- [SN4 – SN7, SN9, SN10, SN13, SN14, SN17](plans/decisions.md) — counts. [SN8](plans/decisions.md) — names.
- [SN3](plans/decisions.md) push policy; [SN11](plans/decisions.md) route review final; [SN12](plans/decisions.md) approved.

## 4. Features and order

1. `counts-names-and-searches` (flow) — [story](plans/features/counts-names-and-searches/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 51 and 60: a count checked against the figure seen; a deleted item named (RC-1 – RC-3) | feature | — | `/be-build-requirement`, `be-idempotency-guard` | A-1, A-2, A-4, A-13 | Claude | done |
| 2 | Bug 54: a purchase's names (RC-4) | feature | — | `/be-build-requirement` | A-7 | Claude | done |
| 3 | Bugs 56, 58 and 61: searches as typed (RC-5 – RC-7) | feature | — | `/be-build-requirement` | A-9, A-11, A-14 | Claude | done |
| 4 | The cards' steps on the running app; reviews and gates | flow | 1, 2, 3 | `be-kickoff-iteration` › Close | all | Claude | done |

Rows 1, 2 and 3 touch separate files and run at the same time.

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.*` | [requirements/operations.md](plans/requirements/operations.md) |
| `realtime.stock-check` | [requirements/realtime.md](plans/requirements/realtime.md) |
| `quality.old-tabs` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None waiting.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; every situation of the limit list proven; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close
gates green; `plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; integration tests with real saves at the same moment, unit tests beside the changed files,
and the cards' own steps on the running app.

### Limit list — what can really happen after the fix

| Bug | Situations |
| --- | --- |
| 51 | two people save the same item at once; double click; retry after the answer was lost, also after closing or reloading; a use logged while the count is typed; an old website tab that sends no seen figure; Edit item: another field and the stock changed together |
| 52 | none — it only reads what is typed against the list on the screen |
| 53 | none — it only reads what is typed |
| 54 | the vendor deleted while the bill is open; bills saved before the change |
| 55 | "Reorder low items" tapped twice; a bill that already has 50 rows |
| 56 | people saved before the change; a handle saved without the `@` |
| 57 | no internet at the minute's read; a colleague uses stock after the count was typed; the check left open while the page sleeps |
| 58 | mobiles saved before the change |
| 59 | the language changed while a box is open |
| 60 | several counted items deleted; the item deleted between the read and the save |
| 61 | mixed digits in one box; people saved before the change |
