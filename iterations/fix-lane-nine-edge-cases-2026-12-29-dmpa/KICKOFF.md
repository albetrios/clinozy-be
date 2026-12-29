# fix-lane-nine-edge-cases-2026-12-29-dmpa — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-nine-edge-cases-2026-12-29-dmpa` (type `fix`, topic `lane-nine-edge-cases`) |
| Mode | initial — Baseline `none` ([LN1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `d1ccb864b017` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-nine-edge-cases` ([LN2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-nine-edge-cases-2026-12-29-dmpa/` — bug 40, the screens of bugs 45, 49 and bugs 43, 44, 46, 47, 48, 99 |

## 2. Goal and scope

**Goal.** Nobody is signed out for a slow connection, and a refused sign-in says why.

**In scope:** bugs 39, 45, 49 on the server, everywhere the same cause reaches.
**Out of scope:** `BRIEF.md` › Out of scope; bugs 40, 43, 44, 46, 47, 48, 99 have no server part.

## 3. Locked decisions

- [LN4 – LN8, LN11 – LN13, LN16](plans/decisions.md) — what each fix does.
- [LN3](plans/decisions.md) push policy; [LN14](plans/decisions.md) route review final; [LN15, LN17](plans/decisions.md) approved.

## 4. Features and order

1. `lane-nine-sign-in` (flow) — [story](plans/features/lane-nine-sign-in/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 39: repeats of one browser (BC1, BC2, BC4) | feature | — | `/be-build-requirement`, `be-db-migration-maintainer` | A-1 – A-3 | Claude | not started |
| 2 | Bug 49: the reasons (BC3) | feature | — | `/be-build-requirement`, `be-api-contract-guard` | A-14 | Claude | not started |
| 3 | Bug 45: a blank first name (BC5) | feature | — | `/be-build-requirement` | A-9 | Claude | not started |
| 4 | Every card's steps on the running app; reviews, gates | flow | 1–3 | `be-kickoff-iteration` › Close | A-1 – A-3, A-9, A-14 | Claude | not started |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `operations.renew-repeat`, `operations.replay-ends-sessions`, `operations.sign-in-reasons` | [requirements/operations.md](plans/requirements/operations.md) |
| `data.retired-keys`, `data.first-name-not-blank` | [requirements/data.md](plans/requirements/data.md) |
| `quality.renewal-window` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LN6, LN8, LN12](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the auth integration suites, the unit tests beside the changed
files and the cards' steps on the running app. Tests are the ones the change can reach (`pnpm test:select`).
