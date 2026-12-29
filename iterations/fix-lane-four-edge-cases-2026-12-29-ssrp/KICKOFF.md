# fix-lane-four-edge-cases-2026-12-29-ssrp — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-lane-four-edge-cases-2026-12-29-ssrp` (type `fix`, topic `lane-four-edge-cases`) |
| Mode | initial — Baseline `none` ([LF1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `b16ce30f0aab` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/lane-four-edge-cases` ([LF2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-lane-four-edge-cases-2026-12-29-ssrp/` — the delete box, the way back, the copied session |

## 2. Goal and scope

**Goal.** A patient's private words, paid sessions, plan and lists stay right, whoever looks and whatever was deleted.

**In scope:** bugs 18, 20, 22, 23, 24, 25 on the server, and the records they left wrong. **Out of scope:** `BRIEF.md` › Out
of scope; A-9, A-11 and the offer in A-14 are the website's.

## 3. Locked decisions

- [LF4 – LF6, LF9, LF12, LF15 – LF18](plans/decisions.md) — what each fix does.
- [LF3](plans/decisions.md) push policy; [LF20](plans/decisions.md) route review final; [LF21](plans/decisions.md) approved.

## 4. Features and order

1. `lane-four-patients` (flow) — [story](plans/features/lane-four-patients/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 18: the words of a note (BC1, BC2) | feature | — | `/be-build-requirement` | A-1, A-2 | Claude | open |
| 2 | Bug 22: ideas that fit (BC1) | feature | 1 | `/be-build-requirement` | A-3 – A-5 | Claude | open |
| 3 | Bug 23: lists of live patients (BC5) | feature | — | `/be-build-requirement` | A-6 | Claude | open |
| 4 | Bug 24: a free session number (BC4) | feature | — | `/be-build-requirement` | A-7, A-8 | Claude | open |
| 5 | Bug 25: one line per service (BC2, BC3) | feature | 1 | `/be-build-requirement` | A-10 | Claude | open |
| 6 | Bug 20: what was bought follows the person; the contact (BC6, BC7) | feature | — | `/be-build-requirement`, `be-i18n-message-guard` | A-12 – A-15 | Claude | open |
| 7 | Repair of the records the bugs left wrong (LF18) | feature | 4 – 6 | `be-db-migration-maintainer` | A-16 | Claude | open |
| 8 | Every card's steps on the running app; reviews and gates | flow | 1 – 7 | `be-kickoff-iteration` › Close | A-1 – A-16 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.bought-follows-person`, `data.session-number-once`, `data.plan-line-once`, `data.old-records-repaired` | [requirements/data.md](plans/requirements/data.md) |
| `access.note-words` | [requirements/access.md](plans/requirements/access.md) |
| `operations.delete-warns`, `operations.reopen-file`, `operations.idea-fits`, `operations.deleted-leaves-lists` | [requirements/operations.md](plans/requirements/operations.md) |
| `quality.same-moment` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[LF7, LF8, LF10, LF11, LF13, LF14, LF19](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by an integration suite over the app routes, the unit tests beside the changed
files and the cards' own steps on the running app. The change stays inside `src/domains/app` and one migration of app tables,
so no code on the escalation list is touched: each row and Close run what the change can reach.
