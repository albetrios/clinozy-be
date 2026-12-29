# Brief — Lane five (Medicines and new sale): ten edge-case bugs in stock, discounts and the sale form

## What changes

Ten bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **51 — The near-expiry discount is for near-expiry packs only.** Once the old packs are sold, fresh packs sell at full price. Every medicine that has the discount offers "Remove discount", and the bulk remove clears a leftover one too.
- **52 — One medicine without its maker never empties the list.** A medicine brought back after its manufacturer was deleted comes back with no manufacturer; every other medicine still shows and sells.
- **54 — Expired packs are not stock to sell.** New sale, the medicines list, prescriptions and reorders count only unexpired packs, and name the expired ones apart ("0 in stock · 10 expired").
- **55 — Stock never goes into a deleted medicine.** Packs that come back or arrive for a deleted medicine bring the medicine back to the list with that stock.
- **56 — A deleted supplier does not lock a medicine.** A batch keeps the supplier it was bought from; its count can still be corrected.
- **64 — What the form lets you type can be saved.** The composition stops at 160 letters and the batch number at 20, in every form that takes one.
- **7 — A locked bill says why.** The bottom line of a bill locked by a closed day names the closed day, not the person's role.
- **86 — The quantity can be read.** In a new sale of a medicine sold in packs, the quantity box is wide enough for its number.
- **90 — A price with a comma is a price.** "@1,250" in a quick line is the rate ₹1,250, never part of a new item's name.
- **92 — Nothing is added as new before the list has loaded.** While the list loads, the quick line says so and Enter waits.

## Why

Fresh medicines are sold too cheap, stock disappears or is shown where there is none, and the clinic's lists fill with wrong items.

## Affected screens, entities and routes

- Screens: Medical › Medicines, New sale, a bill's drawer, Edit medicine, Receive goods, New purchase order, a clinic stock purchase, a prescription
- Entities: medicine, medicine batch, manufacturer, supplier, medical sale, medical purchase order, supplier credit
- Routes: `medicines` (list, export, read, change, restore, near-expiry discount); `medical-sales` (create, delete, returns); `medical-purchase-orders` (receive); a supplier's `credits` (delete)

## Rules

- A pack is near expiry when its month ends within 90 days and has not ended — the widest window the discount can be set for.
- `quantity` stays the sum of all batches; what can be sold is the unexpired part.
- A medicine with stock is a live medicine.
- A reference is checked when it is set or changed, not when it is sent back unchanged.
- Permissions, routes and response fields do not change.

## Acceptance criteria

- [ ] A-1 A sale without a discount over two near-expiry packs and one fresh pack bills the two at the medicine's discount and the fresh one at full price; a sent discount applies to every pack.
- [ ] A-2 New sale fills the discount only while every pack of the line is near expiry, follows the quantity until someone types a discount, and shows the bill that is saved.
- [ ] A-3 "Remove discount" is on every medicine with a discount; the bulk remove clears the window's discounts and the leftover ones, and leaves the others.
- [ ] A-4 A medicine whose manufacturer is deleted answers `manufacturer: null`, sorts with those without one, and the list, New sale and the pickers keep working.
- [ ] A-5 `stock_level` and its filter count unexpired packs only: all expired is `out`.
- [ ] A-6 New sale says "0 in stock · 10 expired" and refuses the line before the save; the list, prescriptions and reorders agree.
- [ ] A-7 A return, a voided sale, received goods and a voided supplier credit bring a deleted medicine back with its stock, and the audit log names it.
- [ ] A-8 When another medicine took the name meanwhile, that write is a 409 in plain words and nothing is saved.
- [ ] A-9 Goods received for a deleted medicine sold loose count its units, not its packs.
- [ ] A-10 A batch whose supplier was deleted takes a new count and keeps its supplier; a new batch or price naming a deleted supplier is a 400.
- [ ] A-11 Stock already sitting in deleted medicines is back in the list after the deploy; a second run changes nothing.
- [ ] A-12 The composition box stops at 160 letters and every batch number box at 20.
- [ ] A-13 The bottom line of a bill or sale locked by a closed day names the closed day; a role without the right still reads the role line.
- [ ] A-14 A three-digit quantity of a pack medicine is readable in New sale from 375 to 1920 px.
- [ ] A-15 "glycolic peel 3 @1,250" is three at ₹1,250 on every quick line; "1,00,000" and "1,250.50" too; a half-typed price is never put in a new item's name.
- [ ] A-16 With the list still loading, Enter adds nothing and creates nothing; once loaded, the real item is added.

## Out of scope

- Bug 66 (packs of one medicine with different MRPs), by the user's word, and every bug of the other lanes.
- New permissions, routes or screens.
