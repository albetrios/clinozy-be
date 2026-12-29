# fix-bill-save-and-contact-form-2026-12-29-fdxv — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-bill-save-and-contact-form-2026-12-29-fdxv` (type `fix`, topic `bill-save-and-contact-form`) |
| Mode | initial — Baseline `none` ([BF1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `d961f60ec272` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/bill-save-and-contact-form` ([BF2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-bill-save-and-contact-form-2026-12-29-fdxv/` — bugs 11, 14, 15 |

## 2. Goal and scope

**Goal.** What a patient bought stays theirs, and nothing typed or stored disappears without a word.

**In scope:** bugs 12, 13, the server half of 15, and the repair. **Out of scope:** `BRIEF.md` › Out of scope.

## 3. Locked decisions

- [BF4](plans/decisions.md) preferences: English, a number may come first · [BF5](plans/decisions.md) restore the proven, list the rest · [BF6](plans/decisions.md) the accepted limit.
- [BF3](plans/decisions.md) push policy; [BF12](plans/decisions.md) route review final; [BF13](plans/decisions.md) approved.

## 4. Features and order

1. `bill-and-contact` (flow) — [story](plans/features/bill-and-contact/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 12: a kept line keeps the sessions it sold | feature | — | `/be-build-requirement` | A-1 – A-3, A-6 | Claude | open |
| 2 | Bug 13: the sessions a unit was sold with; a package by its sale | table | 1 | `be-schema-generator`, `be-db-migration-maintainer` | A-4 – A-6 | Claude | open |
| 3 | Bug 15: a preference may start with a number | feature | — | `/be-build-requirement`, `be-i18n-message-guard` | A-12 | Claude | open |
| 4 | Repair of the records bugs 12 and 13 left wrong | feature | 1, 2 | `be-db-migration-maintainer` | A-7 | Claude | open |
| 5 | Acceptance on the running app, a separate review, gates | flow | 1–4 | `be-kickoff-iteration` › Close | A-1 – A-13 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.kept-line-sessions`, `data.package-by-sale`, `data.old-records-repaired` | [requirements/data.md](plans/requirements/data.md) |
| `operations.short-mobile`, `operations.contact-save`, `operations.preference-words` | [requirements/operations.md](plans/requirements/operations.md) |
| `quality.two-at-once` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[BF7–BF11](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green;
`plans/test-report.md` and its log row written.

## 10. Verification

Each criterion of `BRIEF.md` is proven by the billing, patients and contacts suites, the unit tests beside the changed
files, and the running app. Two migrations and no code on the escalation list → the tests the change can reach.
