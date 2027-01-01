# fix-day-close-and-bill-form-2026-12-30-xgbp — route changes

Iteration `fix-day-close-and-bill-form-2026-12-30-xgbp` · MODE initial (Baseline `none`, [DC1](decisions.md)) · Intake mode `brief` ·
Intake hash `48b4a270e1bd` · 2026-12-30.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Day close | 0 | 4 | 0 |
| Branches | 0 | 1 | 0 |
| Invoices | 0 | 4 | 0 |
| Pending credits | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — takes an optional `expected_cash`; refused when it moved | POST | `/api/v1/app/day-closes/{day_close_id}/close` | payment · update | close a day | `BRIEF.md` › 80 | `POST /api/v1/app/day-closes/{day_close_id}/close` · `95a9227f` |
| RC-2 | CHANGED — today and yesterday only | POST | `/api/v1/app/day-closes/{day_close_id}/reopen` | payment · delete | reopen a day | `BRIEF.md` › 81 | `POST /api/v1/app/day-closes/{day_close_id}/reopen` · `95a9227f` |
| RC-3 | CHANGED — events carry their figures | GET | `/api/v1/app/day-closes` | payment · read | list days | `BRIEF.md` › 81, 82 | `GET /api/v1/app/day-closes` · `95a9227f` |
| RC-4 | CHANGED — as RC-3 | GET | `/api/v1/app/day-closes/{day_close_id}` | payment · read | read a day | `BRIEF.md` › 81, 82 | `GET /api/v1/app/day-closes/{day_close_id}` · `95a9227f` |
| RC-5 | CHANGED — also name and address | GET | `/api/v1/app/branches/{branch_id}/contact` | organization · read | a paper's branch | `BRIEF.md` › 76 | `GET /api/v1/app/branches/{branch_id}/contact` · `6b692af2` |
| RC-6 | CHANGED — keeps the branch's GSTIN | POST | `/api/v1/app/invoices` | payment · create | make a bill | `BRIEF.md` › 76 | `POST /api/v1/app/invoices` · `6b692af2` |
| RC-7 | CHANGED — its invoice keeps the GSTIN | POST | `/api/v1/app/medical-sales` | as today | make a sale | `BRIEF.md` › 76 | `POST /api/v1/app/medical-sales` · `6b692af2` |
| RC-8 | CHANGED — returns `gst_number` | GET | `/api/v1/app/invoices` | payment · read | list bills | `BRIEF.md` › 76 | `GET /api/v1/app/invoices` · `6b692af2` |
| RC-9 | CHANGED — as RC-8 | GET | `/api/v1/app/invoices/{invoice_id}` | payment · read | read a bill | `BRIEF.md` › 76 | `GET /api/v1/app/invoices/{invoice_id}` · `6b692af2` |
| RC-10 | CHANGED — returns `given_back_amount` and `undoable_given_back_amount` | GET | `/api/v1/app/pending-credits` | payment · read | list credits | DC18 (review of bug 79) | `GET /api/v1/app/pending-credits` · `8296a474` |
| RC-11 | CHANGED — as RC-10 | GET | `/api/v1/app/pending-credits/{pending_credit_id}` | payment · read | read a credit | DC18 (review of bug 79) | `GET /api/v1/app/pending-credits/{pending_credit_id}` · `8296a474` |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | close a day | input, behaviour | count and reason only; any moved expected cash closed silently | the expected cash seen may be sent; a moved one is refused with the new amount | DC2, DC3 |
| RC-2 | reopen a day | behaviour | any closed day | today and yesterday only | DC4 |
| RC-3, RC-4 | read days | output | events: kind, text, who, when | also counted, expected, reason, opening | DC6 |
| RC-5 | branch contact | output | phone, GSTIN | also name and address | DC9 |
| RC-6 – RC-9 | bills | output, behaviour | GSTIN read live from the branch | kept on the bill when made | DC10 |
| RC-10, RC-11 | credit reads | output | settled amount, status, settlements | also the money given back (DC18) and the part of it the reader can still undo — a day still open (DC25), their branch and `payment:delete` (DC26) | DC18, DC25, DC26 |
