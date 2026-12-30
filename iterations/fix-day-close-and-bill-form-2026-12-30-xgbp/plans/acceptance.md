# fix-day-close-and-bill-form-2026-12-30-xgbp — acceptance

The server's half; the website's criteria are in clinozy-fe, same iteration.

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-3 A bill of a closed branch reads its name, address, phone and GSTIN for every role; no GSTIN, no line; a new bill keeps its GSTIN | `BRIEF.md` › A-3 | | |
| A-4 After yesterday closes, today's carried opening is its count, logged; a recount stays | `BRIEF.md` › A-4 | | |
| A-6 Deleting the refund of a give-back opens the credit again and the bill is paid again; a closed day keeps it | `BRIEF.md` › A-6 | | |
| A-7 Cash recorded while counting: the close is refused with the new amount; then it closes; two closes at once: one counts | `BRIEF.md` › A-7 | | |
| A-8 No reopen before yesterday; the close log keeps count, expected and reason; a day reopened a minute ago waits | `BRIEF.md` › A-8 | | |
| A-9 A day that closed itself below zero keeps expected, counted and reason on its event | `BRIEF.md` › A-9 | | |
