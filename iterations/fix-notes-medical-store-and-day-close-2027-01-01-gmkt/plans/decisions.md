# fix-notes-medical-store-and-day-close-2027-01-01-gmkt — decisions

| # | Decision | Why |
| --- | --- | --- |
| SN1 | Baseline `none`, brief from scratch | a fix with no design files |
| SN2 | Branch `fix/notes-medical-store-and-day-close` in both repositories | `fix/<topic>`; `claude/*` is refused at push |
| SN3 | Process `full`, never lite; the owner's go covers plan approval, push, PR and merge; the server merges first | the owner's standing instruction for iteration 15 |
| SN4 | Bug 211: `q` on the prescription lists also reads the patient's name and mobile (the contact's `search_text`, typed numbers read), not only the prescription number; the 400 for a non-number `q` goes | one search box for the pharmacy queue, the same helper invoices, payments and medical sales use; additive, an old website still sends numbers |
| SN5 | Bug 211: how many wait comes from the list's existing `meta.pagination.estimated_total` (first page) — no new route | the count pattern every list already has |
| SN6 | Bug 211: `GET /app/medical-sales/dues` answers `meta.summary { customer_count, due_total }` over every buyer the filters (branch included) match, ignoring `limit`; rows stay capped at 100 | the list `meta` extra pattern (suppliers' `payable_total`); additive, no new route, an old website ignores it |
| SN7 | The dues rows and the summary are read in one transaction snapshot (REPEATABLE READ, read only) | a sale saved between two reads must not make the number and the rows disagree |
| SN8 | Bugs 93, 100, 102, 103, 108, 117, 208 and 216 change no route | the server already filters sales by branch and sends each credit's status and applied amount |
| SN9 | No saved record is changed: notes filed wrongly before the fix stay as they are | never rewrite past clinical records; the doctor can correct them |
| SN10 | Route review final 2027-01-01, every sub-domain confirmed | the owner's go |
| SN11 | Plan approved 2027-01-01 | the owner's go |
| SN12 | SN7 built as one statement, not a REPEATABLE READ transaction: the summary comes from window functions (`count(*) over ()`, `sum(sum(due_amount)) over ()`) in the rows' own grouped query | the organization context opens its transaction at READ COMMITTED and sets its variables first, so the isolation level cannot be raised after; one statement reads one snapshot, which is what SN7 asks |
| SN13 | Bug 211 search written as a subquery in the prescriptions repository (the patient's contact `search_text`) | another domain's repository may not be imported; medical sales inline the same shape |
| SN14 | The dues summary carries no `covers_every_branch` flag | the reminders panel already works inside the header's branch pick, and a member limited to branches only ever sees theirs; a flag would add a word no screen reads |
| SN15 | glob lifted to 15 under `@fastify/static` and `@sentry/bundler-plugins` | a new advisory (GHSA-ph72-6qx5-m2gq, moderate) has no 14.x fix and failed the production-tree audit on main and every pull request; both call only the unchanged promise `glob()` |
| SN16 | The removed 400 example of `GET /app/patient-prescriptions` replaced by a real captured 400 (an unknown `status`) | the review: the spec still published an error the route can no longer return |
