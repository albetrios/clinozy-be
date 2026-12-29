# Brief — receiving and returning medicine stock keeps the right money, items and counts

## What changes

- **Bug 6 (high)** — Return expiring stock: a batch without a buying rate is credited at the chosen supplier's price, as the form shows; with no price anywhere the form asks for one. Today ₹0 is saved.
- **Bug 7 (high)** — An order with GST on top: the batch, the supplier's price, the margin, a return and the next order all use the cost with GST. Today they use the bare rate.
- **Bug 8 (high)** — Receive goods: an unexpected item takes the order's GST choice, and shows it. Today it is saved as GST inside.
- **Bug 9 (medium)** — Receive goods after a colleague changed the order: plain words and a Reload that shows the new items and keeps what was typed. Today a code, again and again.
- **Bug 10 (medium)** — Loose tablets read as packs and loose units in Credits, New purchase order and Receive goods. Today "25 packs" for 25 tablets.

## Why

The clinic loses money on returns, books bills lower than the supplier's, gets stuck receiving goods, and sends wrong counts to suppliers. Found live on 28 December 2026, seen again on main (`b22efe0`, `4616fb2`) on 29 December 2026.

## Affected screens, entities and routes

- Screens: Medical › Medicines (Return expiring stock), Purchases (New purchase order, Receive goods), Credits
- Entities: medicine batch, supplier price, purchase order and its lines, supplier credit
- Routes: return stock to a supplier, a supplier's credits, all credits, receive an order, create and change an order

## Rules

- A batch with a buying rate keeps using it; a medicine sold loose counts one unit's rate; a voided credit puts the packs back and takes the money off.
- Orders with GST inside the rate, the order's own figures and the monthly GST summary stay as they are.
- A medicine not on the order keeps its own GST percent; extra lines still go into stock with batch and expiry.
- Goods are never received twice; an order nobody changed is received as today; a cancelled or received order is still refused.
- Whole-pack medicines read as today; amounts and stock numbers do not change.
- Old batches and supplier prices from "GST on top" orders are corrected. Past credits and received bills stay as they are (the user's answer).
- Rates stay in whole paise, and a free pack is valued as today (the user's answers).

## Acceptance criteria

- [ ] A-1 Batch without a rate, supplier price ₹200, 5 packs: the saved credit is ₹1,000.
- [ ] A-2 Batch with rate ₹200: the credit is still ₹1,000; a loose medicine counts one unit's rate; a void puts the packs back and takes the money off.
- [ ] A-3 The amount in the form and in the message are always the same, also when the price changed meanwhile.
- [ ] A-4 No price anywhere: the form asks; ₹0 is never saved in silence.
- [ ] A-5 10 at ₹100 + 18% on top, received, all 10 returned: credit ₹1,180, due ₹0.
- [ ] A-6 The next order for this medicine costs the same as the last one (₹1,180 for 10), with GST inside or on top.
- [ ] A-7 The margin uses ₹118; of ₹100 + 18% and ₹110 with GST inside, the ₹110 supplier is the cheaper one.
- [ ] A-8 Orders with GST inside, the order's own figures and the GST summary do not change.
- [ ] A-9 Old batches and supplier prices from "GST on top" orders carry the GST after the update; a second run changes nothing; right ones stay.
- [ ] A-10 10 ordered at ₹200 + 18%, 5 extra at ₹200: total ₹3,540, GST ₹540 in the order and the month's summary, "18% extra" on both lines.
- [ ] A-11 An order with GST inside gives the same total as before; a medicine not on the order keeps its own percent; the form shows the extra line's GST.
- [ ] A-12 An order changed meanwhile: a plain message with Reload and no code; Reload shows the new items without a browser refresh.
- [ ] A-13 Batch and expiry of an unchanged medicine are kept after Reload.
- [ ] A-14 Goods are never received twice; a cancelled or received order is refused.
- [ ] A-15 25 tablets of a 10-pack read "2 packs + 5" in Credits, on screen and in the exported file.
- [ ] A-16 64 tablets read "6 packs + 4 in stock" in New purchase order and Receive goods; whole-pack medicines read as before.

## Out of scope

- Every other bug of the report; correcting past credits and received bills; rates finer than a paisa; the value of free packs.
