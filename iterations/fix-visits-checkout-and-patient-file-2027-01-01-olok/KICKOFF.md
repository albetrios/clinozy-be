# fix-visits-checkout-and-patient-file-2027-01-01-olok — kickoff

## 1. Header

| Field | Value |
| --- | --- |
| Iteration | `fix-visits-checkout-and-patient-file-2027-01-01-olok` (type `fix`, topic `visits-checkout-and-patient-file`) |
| Mode | initial — Baseline `none` ([VC1](plans/decisions.md)) |
| Baseline | `none` |
| Intake mode | `brief` |
| Intake note | 1 received (BRIEF.md) · from scratch |
| Drop placed | 2027-01-01 |
| Intake hash | `ee7d02572f4c` |
| Schema-routes | — (brief from scratch) |
| Date | 2027-01-01 |
| Branch | `fix/visits-checkout-and-patient-file` ([VC2](plans/decisions.md)) |
| Sibling | clinozy-fe `iterations/fix-visits-checkout-and-patient-file-2027-01-01-olok/` — every bug's website side |

## 2. Goal and scope

**Goal.** No two bills share a number under one GST number; the visit, its bill and its next step are the right ones.

**In scope:** the server side of bug 73. **Out of scope:** `BRIEF.md` › Out of scope; the other eight bugs have no server side
(they use the routes as they are — [route-changes.md](plans/route-changes.md)).

## 3. Locked decisions

- [VC3 – VC7](plans/decisions.md) — how the count works, old bills untouched.
- [VC8, VC10](plans/decisions.md) — the server's delete rule and the visit stage stay as they are.
- [VC2](plans/decisions.md) push policy; [VC17](plans/decisions.md) route review final; [VC18](plans/decisions.md) approved.

## 4. Features and order

1. `visits-checkout` (flow) — [story](plans/features/visits-checkout/story.md).

## 5. ROUTE

| # | Work item | Kind | Depends on | Skill/driver | Acceptance | Assignee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 73: one invoice count per GST number and year ([routes-final.md § 1](plans/routes-final.md)) | sub-domain | — | `/be-build-requirement` | A-3, A-4 | Claude | done |
| 2 | Limit tests, reviews, gates, acceptance on the running app | flow | 1 | `be-kickoff-iteration` › Close | A-3, A-4 | Claude | done |

Files of row 1 (no other row changes them): `migrations/<new>_invoice_number_series_per_gstin.sql`,
`migrations/<new>_invoices_series_number_unique.sql`, `src/domains/app/sub-domains/billing/invoices/invoices.schema.ts`,
`src/domains/app/sub-domains/record-counters/record-counters.schema.ts`,
`src/domains/app/sub-domains/billing/__tests__/integration/invoice-numbering.integration.test.ts`, the invoices overview doc.

## 6. Requirements index

| Identifier | File |
| --- | --- |
| `data.invoice-series-per-gstin` | [requirements/data.md](plans/requirements/data.md) |
| `access.delete-only-with-right`, `access.reviews-outside-clinical-notes` | [requirements/access.md](plans/requirements/access.md) |
| `operations.visit-by-card`, `operations.paid-visit-moves-on`, `operations.package-words`, `operations.saved-bill-due` | [requirements/operations.md](plans/requirements/operations.md) |
| `realtime.visit-reads-again`, `realtime.activity-after-money` | [requirements/realtime.md](plans/requirements/realtime.md) |

The other requirement files are n/a (written, saying why).

## 7. Open AMBER items

None.

## 8. Standing deviations

n/a — Baseline `none`.

## 9. Definition of done

Every ROUTE row `done`; `plans/acceptance.md` filled; `AS-BUILT.md` closed; the Close gates green; `plans/test-report.md` and
its log row written.

## 10. Verification

Each criterion traced to `BRIEF.md`; every situation in `BRIEF.md` › Limits for bug 73 proven by one small real test, "two
people at once" by two real saves sent together to the server. The tests are chosen by the selection rules; the change touches
a migration, so the billing domain's tests run. The bug's own steps are repeated on the running app.
