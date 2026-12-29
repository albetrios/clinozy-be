# fix-lane-five-edge-cases-2026-12-29-yrxc — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 A sale without a discount over two near-expiry packs and one fresh pack bills the two at the medicine's discount and the fresh one at full price; a sent discount applies to every pack. | `BRIEF.md:38` | — | — |
| A-2 New sale fills the discount only while every pack of the line is near expiry, follows the quantity until someone types a discount, and shows the bill that is saved. | `BRIEF.md:39` | — | — |
| A-3 "Remove discount" is on every medicine with a discount; the bulk remove clears the window's discounts and the leftover ones, and leaves the others. | `BRIEF.md:40` | — | — |
| A-4 A medicine whose manufacturer is deleted answers `manufacturer: null`, sorts with those without one, and the list, New sale and the pickers keep working. | `BRIEF.md:41` | — | — |
| A-5 `stock_level` and its filter count unexpired packs only: all expired is `out`. | `BRIEF.md:42` | — | — |
| A-6 New sale says "0 in stock · 10 expired" and refuses the line before the save; the list, prescriptions and reorders agree. | `BRIEF.md:43` | — | — |
| A-7 A return, a voided sale, received goods and a voided supplier credit bring a deleted medicine back with its stock, and the audit log names it. | `BRIEF.md:44` | — | — |
| A-8 When another medicine took the name meanwhile, that write is a 409 in plain words and nothing is saved. | `BRIEF.md:45` | — | — |
| A-9 Goods received for a deleted medicine sold loose count its units, not its packs. | `BRIEF.md:46` | — | — |
| A-10 A batch whose supplier was deleted takes a new count and keeps its supplier; a new batch or price naming a deleted supplier is a 400. | `BRIEF.md:47` | — | — |
| A-11 Stock already sitting in deleted medicines is back in the list after the deploy; a second run changes nothing. | `BRIEF.md:48` | — | — |
| A-12 The composition box stops at 160 letters and every batch number box at 20. | `BRIEF.md:49` | — | — |
| A-13 The bottom line of a bill or sale locked by a closed day names the closed day; a role without the right still reads the role line. | `BRIEF.md:50` | — | — |
| A-14 A three-digit quantity of a pack medicine is readable in New sale from 375 to 1920 px. | `BRIEF.md:51` | — | — |
| A-15 "glycolic peel 3 @1,250" is three at ₹1,250 on every quick line; "1,00,000" and "1,250.50" too; a half-typed price is never put in a new item's name. | `BRIEF.md:52` | — | — |
| A-16 With the list still loading, Enter adds nothing and creates nothing; once loaded, the real item is added. | `BRIEF.md:53` | — | — |
