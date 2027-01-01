# fix-team-leads-and-store-payments-2027-01-01-zkxb — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-team-leads-and-store-payments-2027-01-01-zkxb` (type `fix`, topic `team-leads-and-store-payments`) |
| Mode | initial — Baseline `none` ([TL1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `bb0506cfcb89` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/team-leads-and-store-payments` ([TL2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-team-leads-and-store-payments-2027-01-01-zkxb/` — rows B–E, the website side of bugs 111, 120, 166, 174, 205, 206 |

## 2. Goal and scope

**Goal.** The team form saves only what changed and offers only what the server allows, every member but the owner can leave,
the leads and appointments lists say the truth, and Medical › Payments holds all of the store's money.

**In scope:** the server side of bug 192 (Row A). **Out of scope:** `BRIEF.md` › Out of scope; bugs 111, 120, 166, 174, 205,
206 have no server side (clinozy-fe); 119 and 204 are already fixed and only checked again ([TL9](plans/decisions.md)).

## 3. Locked decisions

- [TL3](plans/decisions.md) — 192 is a read filter; no migration.
- [TL4, TL5, TL6, TL7, TL8](plans/decisions.md) — how each website fix works (clinozy-fe).
- [TL2](plans/decisions.md) push policy; [TL10](plans/decisions.md) route review final; [TL11](plans/decisions.md) approved.

## 4. Features and order

1. `team-leads-and-store-payments` (flow) — [story](plans/features/team-leads-and-store-payments/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 192 (Row A): Medical › Payments and its export list the money settling a medicine bill's credit, both ways, and its reversal (BC1) | feature | — | `/be-build-requirement` | A-5 | Claude | open |
| 2 | Limit tests, reviews, gates, acceptance on the running app | flow | 1 | `be-kickoff-iteration` › Close | A-1 – A-8 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.grant-within-reach`, `access.leave-clinic` | [requirements/access.md](plans/requirements/access.md) |
| `data.branches-kept`, `data.invited-email-locked` | [requirements/data.md](plans/requirements/data.md) |
| `operations.store-payments-complete`, `operations.age-is-a-filter` | [requirements/operations.md](plans/requirements/operations.md) |
| `realtime.appointments-refresh` | [requirements/realtime.md](plans/requirements/realtime.md) |
| `files.store-payments-export` | [requirements/files.md](plans/requirements/files.md) |
| `quality.save-only-changes` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green; `plans/test-report.md` and
its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; every situation in `BRIEF.md` › Limits for bug 192 proven by one small real test (old
payments without backfill, a reversal, a retried settle, a clinic credit left out, the export alike). The tests are chosen by the
selection rules; the bugs' own steps are repeated on the running app, 119 and 204 too (A-8).
