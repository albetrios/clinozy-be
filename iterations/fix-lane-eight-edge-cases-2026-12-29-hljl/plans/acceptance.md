# fix-lane-eight-edge-cases-2026-12-29-hljl — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Two packs that cost ₹60.03 together, returned one at a time, give back ₹30.02 then ₹30.01; three packs of ₹90.04 give back ₹90.04 in all; the Return screen shows the same amounts. | `BRIEF.md:40` | | |
| A-2 An order of 10 + 2 free received as 0 + 2 is received: 2 packs in stock, the bill ₹0, nothing owed; 0 + 0 is still refused. | `BRIEF.md:41` | | |
| A-3 An order of 100 packs of 100 tablets is received in one batch (10,000 tablets), can be sold from, and the medicine can still be changed; a batch over 9999 packs is refused in those words; an order line over 9999 packs, free ones included, is a 400 when saved. | `BRIEF.md:42` | | |
| A-4 A purchase whose receipt was reverted by hand, deleted and undone, leaves the stock at 0; one that was not reverted comes back in full, also after a second delete and undo. | `BRIEF.md:43` | | |
| A-5 A 30 g tube used 10 g three times is at 0 and Out; a 6 ml kit takes six uses of 1 ml, not a seventh; a revert of each gives back exactly what it took; amounts in units work as before. | `BRIEF.md:44` | | |
| A-6 Stock check and Receive goods with something typed ask "Discard changes?" on ×, Cancel, the backdrop, Esc and Back; Keep editing keeps what was typed; untouched, they close at once. | `BRIEF.md:45` | | |
| A-7 Four orders saved at the same moment with the same new medicine are all saved and name one medicine; the same for stock purchases and a new item. | `BRIEF.md:46` | | |
| A-8 A free pack returned alone goes back into its batch, with no credit note and no payment; the sale reads Returned. | `BRIEF.md:47` | | |
| A-9 06/2028 typed or pasted in an expiry box is 06/28 and saved as June 2028, in Receive goods and in the medicine form; a past expiry asks "Is this right?" before it is saved. | `BRIEF.md:48` | | |
| A-10 The GST box of a purchase order shows 12%, 18% and 28% in full at 1280 and 1920 wide. | `BRIEF.md:49` | | |
| A-11 Two clicks on Use 0–20 ms apart save one use and show one message with one Undo. | `BRIEF.md:50` | | |
| A-12 Items left with a tiny rest by past uses in grams or ml, and stock an undo added by mistake, are right after the migration; a re-run changes nothing. | `BRIEF.md:51` | | |
