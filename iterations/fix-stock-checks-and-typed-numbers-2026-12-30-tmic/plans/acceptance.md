# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Count 9 of 10, a colleague uses 3, save: the stock is not written over; the app asks to count the item again; counted again, the saved change is the one on the screen | `BRIEF.md:42` | pass | `stock-counts-as-seen.integration.test.ts` › over a use logged since; clinozy-fe `StockCheckDrawer.test.tsx`; live |
| A-2 Adjust count and Edit item › In stock behave the same way, and Edit item saves all or nothing | `BRIEF.md:43` | pass | the same suite › adjust, item and count together; clinozy-fe `StockMovementDrawer.test.tsx`, `StockItemDrawer.test.tsx`; live with repeated presses |
| A-3 A row filled with "Fill rest as matching" or "Same as system" makes no movement, whatever happens meanwhile | `BRIEF.md:44` | pass | clinozy-fe `StockCheckDrawer.test.tsx` › follows them, also without internet |
| A-4 Two people save a count of the same item at the same moment: one is saved, the other is asked to count again | `BRIEF.md:45` | pass | the same suite › at the same moment |
| A-5 "chemical peel 4" gives 4 peels; "norazel 10" orders 10 packs of the medicine in the store; "sunscreen 50" one Sunscreen SPF 50; "peel package 4" the package | `BRIEF.md:46` | pass | clinozy-fe `quick-line-match.test.ts`, `InvoiceDrawer.test.tsx`, `PurchaseOrderDrawer.test.tsx`, `use-purchase-quick-line.test.tsx`; live |
| A-6 Qty: 1,000 is 1000 and 1,500 is 1500; 2.5 is 2.5; 1,00 shows a message | `BRIEF.md:47` | pass | clinozy-fe `number-text.test.ts`, `items-field-cells.locale.test.tsx`; live |
| A-7 An old bill of a deleted vendor, with a deleted item, shows the names in the list, in Edit purchase and in the exported file; neither is offered in New purchase | `BRIEF.md:48` | pass | the same suite › names; clinozy-fe `StockPurchaseDrawer.test.tsx`; live: list, drawer, file, not offered |
| A-8 Two typed rows stay with quantity and price after "Reorder low items"; low items come below; none twice | `BRIEF.md:49` | pass | clinozy-fe `stock-purchase-form.test.ts`; live, tapped twice |
| A-9 `@kavya.12.05`, `kavya.12.05` and an email with numbers and dots find the person, in all four lists | `BRIEF.md:50` | pass | `contacts.integration.test.ts` › all four lists; live |
| A-10 A colleague's use shows in an open Stock check within a minute; a count of 10 against 8 shows "+2 piece" and is saved; an item received by a colleague can be used without a reload | `BRIEF.md:51` | pass | clinozy-fe `StockCheckDrawer.test.tsx`; live: shown after 58 s, "+2 piece" saved |
| A-11 A mobile with a space, `+91` or a leading 0 finds the MR and the supplier; a name still does | `BRIEF.md:52` | pass | `medical.integration.test.ts`; live |
| A-12 German `1250,50` and `1.250`, French `1 250,50`, English `1,250.50` are the right amounts on the button and in the books; an unclear one is said | `BRIEF.md:53` | pass | clinozy-fe `drawer-number-controls.locale.test.tsx`; live in German, French, English |
| A-13 Delete a counted item during the check: the message has its name, the other counts stay and are saved next, no code on the screen | `BRIEF.md:54` | pass | the same suite › names the deleted items; live |
| A-14 `١٢٥٠`, `१२५०` and a pasted `١٬٢٥٠` give 1250; a mobile typed in Arabic digits is kept and finds the person | `BRIEF.md:55` | pass | clinozy-fe `number-marks.test.ts`, `app-phone-field.test.ts`; `contacts.integration.test.ts`; live |
