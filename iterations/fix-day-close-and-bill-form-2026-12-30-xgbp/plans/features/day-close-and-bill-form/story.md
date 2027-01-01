Status: ready
Kind: flow
Depends on: none

## Stories

- As a front desk member I want the close stopped when cash came in while I counted so that the day is never saved with a difference I did not see.
- As an accountant I want an old day's first count and reason kept so that a reopen never wipes the record.
- As a clinic I want a forgotten day's money to reach the next opening so that the drawer chain adds up.
- As an owner I want an old bill of a closed branch to print as it was made so that it stays a proper GST bill.

## Rules

- A close is refused when the expected cash moved (`operations.close-on-seen-cash`, `quality.close-concurrency`).
- Reopen only today and yesterday; a reopened day gets a day of grace; every close keeps its figures (`access.reopen-window`, `data.close-figures`, `background.day-close-auto-close`).
- A carried opening follows a later close of the day before; a recount never (`data.carried-opening`, `quality.past-records`).
- A bill keeps its GSTIN; any member prints any branch (`data.bill-gstin`, `access.branch-print`).
- A give-back is undone by deleting its refund (`operations.undo-give-back`).

## Acceptance criteria

- The server's half of A-3, A-4, A-6, A-7, A-8 and A-9 — intake-files/BRIEF.md › Acceptance criteria (the rest is the website's)

## Work items

- every identifier above
