# fix-booking-branches-and-doctors-2027-01-01-lbdt — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-booking-branches-and-doctors-2027-01-01-lbdt` (type `fix`, topic `booking-branches-and-doctors`) |
| Mode | initial — Baseline `none` ([BB1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `553e2da00b1f` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/booking-branches-and-doctors` ([BB2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-booking-branches-and-doctors-2027-01-01-lbdt/` — every bug's website side |

## 2. Goal and scope

**Goal.** A visit is booked at the right branch, with a doctor who works there, for the treatment and length the clinic set
up, and every refusal says why in plain words.

**In scope:** the server side of bugs 118, 156, 198, 199, 202. **Out of scope:** `BRIEF.md` › Out of scope; bugs 105, 107,
114, 162, 201, 203 have no server side.

## 3. Locked decisions

- [BB3 – BB12](plans/decisions.md) — how each fix works.
- [BB2](plans/decisions.md) push policy; [BB13](plans/decisions.md) route review final; [BB14](plans/decisions.md) approved.

## 4. Features and order

1. `booking` (flow) — [story](plans/features/booking/story.md).

## 5. ROUTE

Rows 1–3 change no file in common and run in parallel.

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | S1 — Bug 199: `GET /app/branches/my` answers the branch's default people (BC1) | feature | — | `/be-build-requirement` | A-8, A-17 | Claude | in progress |
| 2 | S2 — Bugs 198, 202, 118, 156: offering and doctor checks on booking, the shared offering helper, plain refusals (BC2–BC5) | feature | — | `/be-build-requirement` | A-4, A-5, A-7, A-10, A-14 – A-16, A-18 | Claude | in progress |
| 3 | S3 — Bug 202: taking a doctor off a branch answers their upcoming appointments there (BC6) | feature | — | `/be-build-requirement` | A-11 | Claude | in progress |
| 4 | Limit tests, reviews, gates, acceptance on the running app | flow | 1–3 | `be-kickoff-iteration` › Close | A-1 – A-19 | Claude | in progress |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `access.offering-by-branch`, `access.doctor-by-branch`, `access.walk-in-branch`, `access.branch-in-form` | [requirements/access.md](plans/requirements/access.md) |
| `data.default-doctor`, `data.clinic-time-zone`, `data.saved-treatment-name` | [requirements/data.md](plans/requirements/data.md) |
| `operations.locked-after-check-in`, `operations.doctor-off-branch`, `operations.own-treatment-wins`, `operations.clicked-time-kept` | [requirements/operations.md](plans/requirements/operations.md) |
| `quality.closed-time-words` | [requirements/quality.md](plans/requirements/quality.md) |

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
