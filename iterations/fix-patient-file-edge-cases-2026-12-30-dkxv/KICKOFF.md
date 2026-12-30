# fix-patient-file-edge-cases-2026-12-30-dkxv — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-patient-file-edge-cases-2026-12-30-dkxv` (type `fix`, topic `patient-file-edge-cases`) |
| Mode | initial — Baseline `none` ([PF1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-30 |
| Intake hash | `e2c55f32c3bb` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-30 |
| Branch | `fix/patient-file-edge-cases` ([PF2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-patient-file-edge-cases-2026-12-30-dkxv/` — every bug's website side |

## 2. Goal and scope

**Goal.** What a person types, sees and prints in a patient's file is that patient's, and complete for their role.

**In scope:** the server side of bugs 65, 67, 69, 72. **Out of scope:** `BRIEF.md` › Out of scope; the other seven bugs have no server side.

## 3. Locked decisions

- [PF7, PF9, PF11, PF12, PF15, PF16](plans/decisions.md) — how each fix works.
- [PF2](plans/decisions.md) push policy; [PF17](plans/decisions.md) route review final; [PF18](plans/decisions.md) approved.

## 4. Features and order

1. `patient-file` (flow) — [story](plans/features/patient-file/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 65: one rule for what the plan holds, and what was held is answered (BC1) | feature | — | `/be-build-requirement` | A-6 | Claude | open |
| 2 | Bug 67: `.jfif` is a JPG photo (BC3) | feature | — | `/be-build-requirement` | A-8 | Claude | open |
| 3 | Bug 69: "no known allergies" on the patient (BC2) | table | — | `/be-build-requirement` | A-10, A-11 | Claude | open |
| 4 | Bug 72: the totals say whether they cover every branch (BC4) | feature | — | `/be-build-requirement` | A-14 | Claude | open |
| 5 | Limit tests, reviews, gates, acceptance on the running app | flow | 1–4 | `be-kickoff-iteration` › Close | A-1 – A-14 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.form-over-open-page`, `access.side-panel-by-role`, `access.branch-dues-words`, `access.allergies-hidden` | [requirements/access.md](plans/requirements/access.md) |
| `data.allergies-written`, `data.birth-kept`, `file.starts-empty` | [requirements/data.md](plans/requirements/data.md) |
| `operations.check-in-plans`, `operations.quick-fill-adds` | [requirements/operations.md](plans/requirements/operations.md) |
| `files.reason-said`, `files.draft-not-printed` | [requirements/files.md](plans/requirements/files.md) |
| `quality.allergy-spellings` | [requirements/quality.md](plans/requirements/quality.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green; `plans/test-report.md` and
its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; every situation in `BRIEF.md` › Limits proven by one small real test, "two people at once"
by two real saves sent together to the server. The tests are chosen by the selection rules; the bugs' own steps are repeated on
the running app.
