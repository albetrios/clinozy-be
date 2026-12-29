# fix-lane-seven-edge-cases-2026-12-29-pqqe — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-seven-edge-cases-2026-12-29-pqqe` (type `fix`, topic `lane-seven-edge-cases`) |
| Mode | initial — Baseline `none` ([LS1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `dddb629ce397` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-seven-edge-cases` ([LS2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-seven-edge-cases-2026-12-29-pqqe/` — every screen |

## 2. Goal and scope

**Goal.** Closing or changing a branch never hides a booked patient, empties a list or saves half of a change.

**In scope:** the server halves of bugs 29, 30 and 35 ([LS4](plans/decisions.md)). **Out of scope:** `BRIEF.md` › Out of scope;
bugs 75, 83, 89, 93 and 97 are the website's.

## 3. Locked decisions

- [LS5, LS7, LS9, LS10, LS11](plans/decisions.md) — what a close refuses, who still sees what, one save for branch and team.
- [LS3](plans/decisions.md) push policy; [LS14](plans/decisions.md) route review final; [LS15](plans/decisions.md) approved.

## 4. Features and order

1. `lane-seven-branches` (flow) — [story](plans/features/lane-seven-branches/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 35: a branch and its team in one save (BC1) | feature | — | `/be-build-requirement`, `be-api-contract-guard` | A-6 | Claude | pending |
| 2 | Bug 30: a close with coming visits is refused, races included (BC2) | feature | 1 | `/be-build-requirement`, `be-i18n-message-guard` | A-3, A-4 | Claude | pending |
| 3 | Bug 30: a closed branch's records stay visible to who works there (BC3) | feature | — | `/be-build-requirement`, `be-rls-tenant-isolation-guard` | A-5 | Claude | pending |
| 4 | Bug 29: a closed branch leaves every saved choice (BC4) | feature | 1 | `/be-build-requirement` | A-1, A-2 | Claude | pending |
| 5 | Every card's steps on the running app; reviews and gates | flow | 1–4 | `be-kickoff-iteration` › Close | A-1 – A-6 | Claude | pending |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.open-branch-choice` | [requirements/data.md](plans/requirements/data.md) |
| `operations.close-needs-no-coming-visits`, `operations.branch-and-team-together` | [requirements/operations.md](plans/requirements/operations.md) |
| `access.closed-branch-records` | [requirements/access.md](plans/requirements/access.md) |
| `quality.no-lost-visit-in-a-race` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LS6, LS8, LS12, LS13](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the branches, appointments and memberships integration suites, the
unit tests beside the changed files, and the card's own steps on the running app.
