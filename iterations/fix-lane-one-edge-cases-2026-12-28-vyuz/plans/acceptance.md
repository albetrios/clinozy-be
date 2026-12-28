# fix-lane-one-edge-cases-2026-12-28-vyuz — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Editing or deleting a payment with a live undo entry is a 409 `already_reversed`; the bill's paid amount does not move; once the undo entry is deleted, both work again. | `BRIEF.md:38` |  |  |
| A-2 An undo entry is not brought back when its payment was deleted or changed meanwhile. | `BRIEF.md:39` |  |  |
| A-3 Restoring a receipt whose bill now belongs to another contact is refused; the bill still shows the full amount due. | `BRIEF.md:40` |  |  |
| A-4 A bill moved to another patient no longer names the first patient's plan row, and that row can be billed again. | `BRIEF.md:41` |  |  |
| A-5 A package lowered from 10 to 9 sessions (quantity 2) stays 9 after an overall discount; one lowered from 3 to 1 (quantity 3) can still be discounted. | `BRIEF.md:42` |  |  |
| A-6 A bill line whose service was deleted takes a new quantity at its old price, keeps its package, and lets another line be added; a new line with the deleted service is a 400. | `BRIEF.md:43` |  |  |
| A-7 Moving a bill's date moves an untouched package end date with it; one set by hand stays; a line changed to another package takes the new package's end date. | `BRIEF.md:44` |  |  |
| A-8 A bill dated 9999-12-31, and dates in the years 0000 and 0026 on a contact, a treatment, a report and a review, are a 400 on that field. | `BRIEF.md:45` |  |  |
| A-9 Deleting the undo entry of a "Take" credit's settlement answers `got_back` again. | `BRIEF.md:46` |  |  |
| A-10 A deleted linked record's field message has no `{{…}}` left, in every language, and says to pick another one. | `BRIEF.md:47` |  |  |
| A-11 Undoing the cancel of a purchase order, or the delete of a stock purchase, whose supplier or vendor is deleted is a 409; it works once the supplier or vendor is back. | `BRIEF.md:48` |  |  |
| A-12 The website shows neither Edit nor Delete on an undone payment, opens no drawer for it, and says it was undone. | `BRIEF.md:49` |  |  |
