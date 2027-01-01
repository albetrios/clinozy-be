# fix-visits-checkout-and-patient-file-2027-01-01-olok — as built

Baseline: none · KICKOFF.md approved 2027-01-01

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 73: one invoice count per GST number and year ([routes-final.md § 1](plans/routes-final.md)) | `invoices.invoice_series` set by `fn_assign_invoice_number` (series `invoices:gstin:<GSTIN>`, else `invoices:<branch_id>`; key `series:fy`; the branch GSTIN read `FOR SHARE`); a one-time seed of GSTIN counters from the legacy per-branch highest number; a branch trigger that, when its GSTIN is removed, raises the branch's own counter to its highest printed number; a unique index on (organization, series, year, number) built `CONCURRENTLY`, checked valid before the per-branch index is dropped, an invalid one from an aborted run renamed aside and dropped first. Migrations `20270101162614`, `20270101162616`. | A GSTIN met for the first time starts at 0001, not after its branches' counts | GST wants consecutive numbers per GSTIN and year; a gap at the start reads as missing bills | [VC23](plans/decisions.md) supersedes VC7's first-met part | `11167a9`, `0d15a3f` | ✓ independent reviewer, two rounds: 3 findings fixed (repeat after GSTIN removal, first-met gap, invalid-index re-run), 1 accepted (a deadlock only when one transaction changes a GSTIN and bills — no route does); pre-merge review (SQL, RLS, idempotency, hardening, verifier): 0 critical/major, 4 minor fixed in `0d15a3f` — a brought-in number gets its series, `chk_invoices_invoice_series`, lock and deploy notes, VC24 pinned by a test |
| 1a | — (not planned) | `GET /app/appointments/{id}` answers `has_prescription_to_fill` — true only for a `checked_in` visit with an approved, unfilled prescription (the pharmacy queue's FILLED rule); every other status answers false without the query; the list is unchanged. | New field on one route (RC-3) | Bug 189's website move needs it: the front desk takes the payment but holds no prescription read | [VC20](plans/decisions.md), [route-changes.md RC-3](plans/route-changes.md) | `05cf238` | ✓ independent reviewer: passed; two nits (least exposure, void and deleted-patient tests) fixed |
| 1b | — (not planned) | glob override raised from `^14.0.6` to `^15.0.14` for `@fastify/static` and `@sentry/bundler-plugins` | Dependency fix | GHSA-ph72-6qx5-m2gq and GHSA-w4g8-mp59-hhc3 failed the required production audit on main; no 14.x fix exists | — (lane repair, no behaviour change) | `f9b7490` | ✓ checked: glob 15 keeps `glob`, `escape`, `Ignore`; audit clean; full suite green |
| 2 | Limit tests, reviews, gates, acceptance on the running app | Limits proven once each ([/limits-proof](plans/acceptance.md)); two real same-time saves on the server: two bills at two branches of one GSTIN (0001, 0002), and two desks moving or completing one paid visit (one 200, one 409, moved once); Marketing's check-in notes stay null (`f1f3b23`). Gates: `pnpm ci:local` steps all green, full `pnpm test` green (fast 7,849; unit-db, e2e, integration 2,732; security and performance run separately). | — | — | — | `f1f3b23` | ✓ |

## After the merge with main

- Main gained bug 76 (a bill keeps its branch's GSTIN, `invoices.gst_number`) and its own glob 15 fix. The glob change of row 1b is main's now (its lockfile and policy test kept). `fn_assign_invoice_number` sets the bill's GSTIN from the same locked branch read as its series, so the two cannot differ ([VC25](plans/decisions.md)); the test failed on the old trigger and passes now (18/18, also as the application role).
- An independent review of that change found no critical or major issue; its five smaller points are fixed: the app's and the seed's own GSTIN reads are gone (the trigger sets it), `chk_invoices_invoice_series` now ties the series to the bill's own GSTIN (or its branch without one), so no later write can print one GSTIN and count under another, and the migrations table, the invoices overview and bug 76's test say so.
- A second independent review of that check found no critical or major issue. Its edge case is fixed: a bill that brings its own series keeps the GSTIN it brought. Bug 76's previous-release trigger now fills one only for a bill with no series yet; without this, the new check refused the bill (the test showed that refusal first).

## Revisions to upcoming rows

- #1a added (VC20): the visit read says whether a prescription waits, so the website can move a paid visit on for a member without prescription read.

## Summary

- Planned, not built (deferred — user OK): none.
- Built, not planned: #1a (`has_prescription_to_fill`, VC20), #1b (glob 15, a required audit lane that main already failed).
- Follow-ups for the next iteration:
  - The check-ins list returns `feel` and `score` to any `patient:read` holder (B1-1); only the notes are hidden. The website now never asks for check-ins without medical-details read (bug 165). Whether the server should also hide feel and score from such members is a product call.
  - Scheduled `k6 SLO gate and scenarios` fails on main daily (not a required lane); not touched here.

## Standing deviations

The complete list of where the code differs from the drop — none for this initial iteration.

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |
