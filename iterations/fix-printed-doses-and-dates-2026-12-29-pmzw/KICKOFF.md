# fix-printed-doses-and-dates-2026-12-29-pmzw — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-printed-doses-and-dates-2026-12-29-pmzw` (type `fix`, topic `printed-doses-and-dates`) |
| Mode | initial — Baseline `none` ([PD1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `e78a3d0f9a8d` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/printed-doses-and-dates` ([PD1](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-printed-doses-and-dates-2026-12-29-pmzw/` — the papers, the exports, the form, the formats |

## 2. Goal and scope

**Goal.** What a patient reads on paper is right and the same, whoever printed it, and a person given a lead knows.

**In scope:** the server's half of bugs 44, 46, 48 and 50. **Out of scope:** `BRIEF.md` › Out of scope; 41, 42, 43, 45, 47 and 49 are the website's.

## 3. Locked decisions

[PD2 – PD7](plans/decisions.md) — what each fix does; [PD8](plans/decisions.md) route review final and approved.

## 4. Features and order

1. `printed-doses` (flow) — [story](plans/features/printed-doses/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 48, 50: the days of a line (RC-2 – RC-5) | feature | — | `/be-build-requirement` | A-8, A-10 | Claude | done |
| 2 | Bug 44: a branch's contact (RC-1) | feature | — | `/be-build-requirement` | A-4 | Claude | done |
| 3 | Bug 46: the new owner is told (RC-6, RC-7) | feature | — | `/be-build-requirement`, `be-workers-events`, `be-i18n-message-guard` | A-6 | Claude | done |
| 4 | The cards' steps on the running app; reviews and gates | flow | 1 – 3 | `be-kickoff-iteration` › Close | A-4, A-6, A-8, A-10 | Claude | done |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.line-days` | [requirements/data.md](plans/requirements/data.md) |
| `access.branch-contact` | [requirements/access.md](plans/requirements/access.md) |
| `notifications.lead-assigned` | [requirements/notifications.md](plans/requirements/notifications.md) |
| `quality.one-notice` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion is traced to `BRIEF.md` and proven by an integration suite over the app routes and by the cards' own steps on the running app.
