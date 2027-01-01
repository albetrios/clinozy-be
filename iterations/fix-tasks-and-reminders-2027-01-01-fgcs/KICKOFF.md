# fix-tasks-and-reminders-2027-01-01-fgcs — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-tasks-and-reminders-2027-01-01-fgcs` (type `fix`, topic `tasks-and-reminders`) |
| Mode | initial — Baseline `none` ([TR1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `28c97e97314f` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/tasks-and-reminders` ([TR2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-tasks-and-reminders-2027-01-01-fgcs/` — bugs 94, 99, 129, 138, 141, 144 |

## 2. Goal and scope

**Goal.** The task rules say what is true: the amount left, one reminder per bill, the patients who need a call.

**In scope:** bugs 125, 132, 133, 134 on the server. **Out of scope:** `BRIEF.md` › Out of scope; bugs 94, 99, 129, 138, 141, 144 are the website's.

## 3. Locked decisions

- [TR4 – TR8](plans/decisions.md) — the four rules; [TR12](plans/decisions.md) old data through the next run.
- [TR3](plans/decisions.md) push policy; [TR13](plans/decisions.md) route review final; [TR14](plans/decisions.md) approved.

## 4. Features and order

1. `true-tasks-and-reminders` (flow) — [story](plans/features/true-tasks-and-reminders/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 125, 132, 133, 134: the task rules (WC-1 – WC-4) — one row, the same two files | background | — | `/be-build-requirement`, `be-workers-events`, `be-test-generator` | A-1 – A-4 | Claude (sub-agent) | open |
| 2 | The bugs' steps on the running app; reviews and gates | flow | 1 | `be-kickoff-iteration` › Close | A-1 – A-4 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `background.payment-words-follow-bill` | [requirements/background.md](plans/requirements/background.md) |
| `background.one-reminder-per-bill` | [requirements/background.md](plans/requirements/background.md) |
| `background.next-visit-passed-follow-up` | [requirements/background.md](plans/requirements/background.md) |
| `background.retarget-future-bookings` | [requirements/background.md](plans/requirements/background.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[TR6](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`, proven by the task-rules integration suite (new cases that fail before and pass after), two saves at the same moment on the server for A-2, and the bugs' steps on the running app. The change touches only `src/domains/app/sub-domains/tasks/` — the tests it can reach, no full-suite escalation.
