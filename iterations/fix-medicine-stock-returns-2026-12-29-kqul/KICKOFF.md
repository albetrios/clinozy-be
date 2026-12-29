# fix-medicine-stock-returns-2026-12-29-kqul — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-medicine-stock-returns-2026-12-29-kqul` (type `fix`, topic `medicine-stock-returns`) |
| Mode | initial — Baseline `none` |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2026-12-29 |
| Intake hash | `5c139cd64a4d` |
| Schema-routes | — (brief from scratch) |
| Date | 2026-12-29 |
| Branch | `fix/medicine-stock-returns` |
| Sibling | clinozy-fe `iterations/fix-medicine-stock-returns-2026-12-29-kqul/` — the screens |

## 2. Goal and scope

**Goal.** Receiving and returning medicine stock keeps the right money, the right items and the right counts.

**In scope:** bugs 6–10, both repositories. **Out of scope:** `BRIEF.md` › Out of scope ([MS4–MS6](plans/decisions.md)).

## 3. Locked decisions

- [MS1–MS3](plans/decisions.md) — scope, push policy, no stops.
- [MS4–MS6](plans/decisions.md) — the three limits the user accepted; the rest of the [limit check](plans/limit-check.md) is built and tested.
- [MS16, MS17](plans/decisions.md) — route review final, approved.

## 4. Features and order

1. `medicine-stock-money` (flow) — [story](plans/features/medicine-stock-money/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 7: a rate is the cost with GST (BC1) | feature | — | `/be-build-requirement` | A-5, A-7, A-8 | Claude | open |
| 2 | Bug 7: old rates, the old release (BC2) | feature | 1 | `be-db-migration-maintainer` | A-9 | Claude | open |
| 3 | Bug 8: an extra line's GST (BC3) | feature | 1 | `/be-build-requirement` | A-10, A-11 | Claude | open |
| 4 | Bug 9: a changed order (BC4) | feature | — | `/be-build-requirement`, `be-i18n-message-guard` | A-12, A-14 | Claude | open |
| 5 | Bug 10: units per pack on a credit (BC6) | table | 2 | `be-schema-generator`, `/be-schema-complete` | A-15 | Claude | open |
| 6 | Bug 6: the price of a return (BC5) | feature | 1, 5 | `/be-build-requirement` | A-1 – A-4 | Claude | open |
| 7 | Reviews, gates, the running app | flow | 1–6 | `be-kickoff-iteration` › Close | A-1 – A-16 | Claude | open |

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.rate-with-gst`, `data.old-rates-corrected`, `data.credit-units-per-pack` | [requirements/data.md](plans/requirements/data.md) |
| `operations.return-price`, `operations.extra-item-gst`, `operations.receive-changed-order` | [requirements/operations.md](plans/requirements/operations.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

[MS7–MS15](plans/decisions.md).

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; every line of `plans/limit-check.md` proven; `AS-BUILT.md` closed;
the Close gates green; `plans/test-report.md` and its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md` and proven by the medical integration suites, a race test for two saves at once, a
migration test on records damaged by hand, and the website in the running app. The change stays inside the medical store
and its migration → the tests the change can reach.
