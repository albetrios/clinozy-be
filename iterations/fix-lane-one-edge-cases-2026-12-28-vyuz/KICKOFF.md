# fix-lane-one-edge-cases-2026-12-28-vyuz — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-one-edge-cases-2026-12-28-vyuz` (type `fix`, topic `lane-one-edge-cases`) |
| Mode | initial — Baseline `none` ([LO1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-28 |
| Intake hash | `610379151a97` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-28 |
| Branch | `fix/lane-one-edge-cases` ([LO2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-one-edge-cases-2026-12-28-vyuz/` — bug 1 on the ledger row |

## 2. Goal and scope

**Goal.** Bills, packages, credits and purchases stay right after an undo, a move, a delete or a wrong date.

**In scope:** bugs 1, 2, 3, 6, 8, 9, 10, 11, 27, 62 on the server. **Out of scope:** `BRIEF.md` › Out of scope, but the
repair of old records, added by the user ([LO29](plans/decisions.md)).

## 3. Locked decisions

- [LO4, LO6, LO9, LO11, LO13, LO15, LO16](plans/decisions.md) — what each fix refuses or keeps.
- [LO3](plans/decisions.md) push policy; [LO18](plans/decisions.md) route review final; [LO19](plans/decisions.md) approved.

## 4. Features and order

1. `lane-one-money` (flow) — [story](plans/features/lane-one-money/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 1, 10: undone payments locked, a payment stays with its payer (BC1) | feature | — | `/be-build-requirement` | A-1 – A-3 | Claude | done |
| 2 | Bugs 2, 3, 9, 10: kept bill lines, the package's end date, the plan row (BC3, BC4) | feature | — | `/be-build-requirement` | A-4 – A-7 | Claude | done |
| 3 | Bugs 11, 27: the years a date takes (BC6) | feature | — | `/be-build-requirement` | A-8 | Claude | done |
| 4 | Bug 8: the credit's state after an undo entry is deleted (BC2) | feature | 1 | `/be-build-requirement` | A-9 | Claude | done |
| 5 | Bugs 6, 62: the reference message; a purchase needs its supplier (BC5, BC7) | feature | — | `/be-build-requirement`, `be-i18n-message-guard` | A-10, A-11 | Claude | done |
| 6 | Acceptance, reviews, gates | flow | 1–5 | `be-kickoff-iteration` › Close | A-1 – A-12 | Claude | done |
| 7 | Money owed again brings its supplier back; the days a package was sold with (LO33, LO34) | feature | 2, 5 | `be-schema-generator`, `/be-schema-complete` | A-7, A-11 | Claude | done |
| 8 | Repair of the records the bugs left wrong (LO30–LO32) | feature | 1–5, 7 | `be-db-migration-maintainer` | A-13 | Claude | done |
| 9 | Every card's steps on the running app; reviews and gates again | flow | 7, 8 | `be-kickoff-iteration` › Close | A-1 – A-13 | Claude | done |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.sessions-kept`, `data.credit-state`, `data.package-end-date`, `data.old-records-repaired` | [requirements/data.md](plans/requirements/data.md) |
| `operations.undone-payment-locked`, `operations.deleted-service-line`, `operations.reference-message`, `operations.payment-stays-with-payer`, `operations.date-years`, `operations.restore-needs-supplier` | [requirements/operations.md](plans/requirements/operations.md) |
| `quality.no-server-error-on-input` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LO5, LO7, LO8, LO10, LO12, LO14, LO17](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the billing, medical and stock integration suites and the unit
tests beside the changed files. The change touches `src/shared` (the date check, the error handler), which is on
the escalation list → the full suite once at Close.
