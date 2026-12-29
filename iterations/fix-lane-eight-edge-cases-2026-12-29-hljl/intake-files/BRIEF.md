# Brief — Lane eight (Purchases, returns and stock): eleven edge-case bugs

## What changes

Eleven bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **53 — The last pack of a sale can always be returned.** A line's returns add up to exactly what the line cost: each return gives the share up to and with its packs, less what the line gave back before. The website's refund figure follows the same rule.
- **57 — A delivery of only free packs is received.** What came is counted in packs, not in money; the bill is ₹0.
- **58 — A big order can be received in one batch.** A batch holds up to 9999 packs, whatever one pack holds; an order line holds at most 9999 packs, free ones included, and says so when it is saved.
- **59 — Undo of a deleted purchase gives back only what the delete took.** Stock reverted by hand before the delete stays reverted.
- **60 — Using an item in grams or ml ends at zero.** An amount in the item's measure is sent and kept as that amount; three times 10 g of a 30 g tube leaves 0, and the sixth 1 ml of a 6 ml kit is accepted.
- **61 — Stock check and Receive goods ask before closing** when something was typed ("Discard changes?").
- **63 — Two people adding the same new medicine or stock item at the same moment** both save, with one medicine.
- **65 — A pack given free can be returned alone.** It goes back into its batch (or is written off) and no money moves.
- **87 — An expiry typed with the full year keeps its year.** 06/2028 becomes 06/28; an expiry already past asks before saving.
- **94 — The GST box of a purchase order shows the whole rate.**
- **95 — A very fast double click on Use shows one message with one Undo.**

## Why

Stock numbers and refunds do not match the shelf or the bill, goods that arrived cannot be entered, and typed work is lost.

## Affected screens, entities and routes

- Screens: Medical › Purchases (New purchase order, Receive goods), Medical › Medicines (the batches of a medicine), Medical › Sales (Return), Clinic stock (Use, Log usage, Stock check, Items, Movements, Purchases)
- Entities: medical purchase order and its lines, medicine, medicine batch, medical sale return, stock item, stock item movement, stock count, stock purchase
- Routes: the create, change and receive of `medical-purchase-orders`; the returns of `medical-sales`; the create and change of `medicines`; the movements of `stock-items`; the create and restore of `stock-purchases`; `stock-counts`

## Rules

- What a line gave back over all its returns is never more than the line cost, and is exactly that once every pack is back.
- An order that can be saved can be received.
- An undo leaves the stock as it was before what it undoes.
- An amount in the item's measure is exact; an item used up is at 0 and Out.
- A form with unsaved changes asks before it closes, on ×, Cancel, the backdrop, Esc and Back.
- Records the bugs left wrong are repaired where the records prove what is right.

## Acceptance criteria

- [ ] A-1 Two packs that cost ₹60.03 together, returned one at a time, give back ₹30.02 then ₹30.01; three packs of ₹90.04 give back ₹90.04 in all; the Return screen shows the same amounts.
- [ ] A-2 An order of 10 + 2 free received as 0 + 2 is received: 2 packs in stock, the bill ₹0, nothing owed; 0 + 0 is still refused.
- [ ] A-3 An order of 100 packs of 100 tablets is received in one batch (10,000 tablets), can be sold from, and the medicine can still be changed; a batch over 9999 packs is refused in those words; an order line over 9999 packs, free ones included, is a 400 when saved.
- [ ] A-4 A purchase whose receipt was reverted by hand, deleted and undone, leaves the stock at 0; one that was not reverted comes back in full, also after a second delete and undo.
- [ ] A-5 A 30 g tube used 10 g three times is at 0 and Out; a 6 ml kit takes six uses of 1 ml, not a seventh; a revert of each gives back exactly what it took; amounts in units work as before.
- [ ] A-6 Stock check and Receive goods with something typed ask "Discard changes?" on ×, Cancel, the backdrop, Esc and Back; Keep editing keeps what was typed; untouched, they close at once.
- [ ] A-7 Four orders saved at the same moment with the same new medicine are all saved and name one medicine; the same for stock purchases and a new item.
- [ ] A-8 A free pack returned alone goes back into its batch, with no credit note and no payment; the sale reads Returned.
- [ ] A-9 06/2028 typed or pasted in an expiry box is 06/28 and saved as June 2028, in Receive goods and in the medicine form; a past expiry asks "Is this right?" before it is saved.
- [ ] A-10 The GST box of a purchase order shows 12%, 18% and 28% in full at 1280 and 1920 wide.
- [ ] A-11 Two clicks on Use 0–20 ms apart save one use and show one message with one Undo.
- [ ] A-12 Items left with a tiny rest by past uses in grams or ml, and stock an undo added by mistake, are right after the migration; a re-run changes nothing.

## Out of scope

- Every other bug of the list (the other lanes), new permissions, new screens.
- The most a single sale line sells (9999 units) and the highest stock level (9999 units): written limits no listed bug names.
