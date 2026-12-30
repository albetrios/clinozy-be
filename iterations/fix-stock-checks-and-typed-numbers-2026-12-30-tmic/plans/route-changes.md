# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — route changes

Iteration `fix-stock-checks-and-typed-numbers-2026-12-30-tmic` · MODE initial (Baseline `none`, [SN1](decisions.md)) · Intake mode `brief` ·
Intake hash `4eca1f3fa7fe` · 2026-12-30.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Clinic stock | 0 | 4 | 0 |
| Searches | 0 | 11 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — optional `expected_quantity_version` on a line; a moved item is refused; an unknown one is named | POST | `/api/v1/app/stock-counts` | stock item · update | save a stock check | `BRIEF.md:7` | as proposed |
| RC-2 | CHANGED — optional `expected_quantity_version` on an `adjust` | POST | `/api/v1/app/stock-items/{stock_item_id}/movements` | stock item · update | adjust to a count | `BRIEF.md:7` | as proposed |
| RC-3 | CHANGED — optional `counted_quantity` with `expected_quantity_version` | PATCH | `/api/v1/app/stock-items/{stock_item_id}` | stock item · update | change an item and its count together | `BRIEF.md:7` | as proposed |
| RC-4 | CHANGED — answer fields `stock_vendor_name` and `items[].stock_item_name` | GET | `/api/v1/app/stock-purchases` | stock item · read | list purchases (the same on every purchase answer and the export) | `BRIEF.md:10` | as proposed |
| RC-5 | CHANGED — reads handles, emails and other digits | GET | `/api/v1/app/contacts` | as today | search people (the same reading in leads, patients and appointments) | `BRIEF.md:12` | as proposed |
| RC-6 | CHANGED — reads a typed mobile | GET | `/api/v1/app/suppliers` | as today | search suppliers | `BRIEF.md:14` | as proposed |
| RC-7 | CHANGED — reads a typed mobile | GET | `/api/v1/app/medical-reps` | as today | search MRs | `BRIEF.md:14` | as proposed |
| RC-8 | CHANGED — reads a typed mobile or handle | GET | `/api/v1/app/invoices` | as today | search bills (the same in payments, pending credits, medicine sales) | [SN15](decisions.md) | as proposed |
| RC-9 | CHANGED — reads a record number in any digits | GET | `/api/v1/app/stock-items` | as today | every list with a running number, and the prescriptions | `BRIEF.md:17` | as proposed |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | save a check | input, behaviour | the count is written over whatever is there | an item that moved since it was seen is refused, by name, and nothing is saved | SN4, SN13 |
| RC-1 | save a check | answer | "No stock item sitm_… here" | the deleted item's name | SN9 |
| RC-2 | adjust | input, behaviour | as RC-1 | as RC-1 | SN4 |
| RC-3 | change an item | input, behaviour | two requests, the second may fail | one, all or nothing | SN7 |
| RC-4 | purchases | answer | the vendor's and items' ids | their names too, deleted ones included | SN8 |
| RC-5 – RC-7 | searches | behaviour | dots taken out of a handle; a spaced mobile finds nobody | found as typed | bugs 56, 58, 61 |
