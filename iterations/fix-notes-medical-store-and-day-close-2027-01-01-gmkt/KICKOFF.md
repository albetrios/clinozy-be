# fix-notes-medical-store-and-day-close-2027-01-01-gmkt — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-notes-medical-store-and-day-close-2027-01-01-gmkt` (type `fix`, topic `notes-medical-store-and-day-close`) |
| Mode | initial — Baseline `none` ([SN1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `00f64620b777` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/notes-medical-store-and-day-close` ([SN2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-notes-medical-store-and-day-close-2027-01-01-gmkt/` — bugs 93, 100, 102, 103, 108, 117, 208, 216 and the website's half of 211 |

## 2. Goal and scope

**Goal.** Every prescription waiting to be filled can be found, and payment reminders give true totals.

**In scope:** the server's half of bug 211 (RC-1 – RC-3). **Out of scope:** `BRIEF.md` › Out of scope; the other bugs are the website's ([SN8](plans/decisions.md)).

## 3. Locked decisions

[SN4 – SN7](plans/decisions.md) — search, count and totals; [SN9](plans/decisions.md) no record rewritten; [SN3](plans/decisions.md) process; [SN10](plans/decisions.md) route review final; [SN11](plans/decisions.md) approved.

## 4. Features and order

1. `notes-branches-and-totals` (flow) — [story](plans/features/notes-branches-and-totals/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 211: the pharmacy queue searched by patient (RC-1, RC-2) | feature | — | `/be-build-requirement`, `be-api-contract-guard` | A-8 | Claude | planned |
| 2 | Bug 211: true reminder totals (RC-3) | feature | — | `/be-build-requirement`, `be-api-contract-guard` | A-9 | Claude | planned |
| 3 | The limits on the running app; reviews and gates | flow | 1, 2 | `be-kickoff-iteration` › Close | all | Claude | planned |

Rows 1 and 2 touch separate files (row 1: `patient-prescriptions/*`, the patients integration tests; row 2: `medical-sales/*`, `base-record.controller.ts`, the medical integration tests) and run at the same time.

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.*` | [requirements/operations.md](plans/requirements/operations.md) |
| `data.no-rewrite` | [requirements/data.md](plans/requirements/data.md) |
| `quality.*` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None waiting.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; every situation of the limit list proven; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close
gates green; `plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; integration tests on the real database; unit tests beside the changed files; the cards' own steps on the running app.

### Limit list — what can really happen after the fix

| Bug | Situations |
| --- | --- |
| 93 | none at once — it only reads the typed text; old data: notes filed before stay as they are (SN9) |
| 100 | old information on screen: a store medicine renamed or added while the note is open (matched by the catalogue read then) |
| 102 | double click on Add; retry after a failed save, also after a reload (the draft is kept); slow internet: Add again while the first save is still going |
| 103 | none at once — it only reads the typed text; other languages keep their rules |
| 108 | right-to-left languages; 360 and 390 wide; long Indian-grouped amounts |
| 117 | tapped twice; an order that already has 50 rows; a low medicine already typed |
| 208 | another role limited to one branch; the branch changed while the list is loading (no mix of old and new answers); old tabs |
| 211 | two people at once: a sale fills a prescription while the queue is read (it leaves on the next read; number and rows from one snapshot — SN7); slow internet while scrolling; more than 100 buyers; old website tabs sending a number `q` |
| 216 | old information: a credit set against an order while the drawer is open; credits applied before the fix |
