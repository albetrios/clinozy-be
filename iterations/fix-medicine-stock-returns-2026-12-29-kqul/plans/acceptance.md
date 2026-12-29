# fix-medicine-stock-returns-2026-12-29-kqul — acceptance

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 Batch without a rate, supplier price ₹200, 5 packs: the saved credit is ₹1,000. | `BRIEF.md:33` | pass | `medical-stock-returns.integration.test.ts` › A-1; live: form ₹1,000, saved ₹1,000 |
| A-2 Batch with rate ₹200: the credit is still ₹1,000; a loose medicine counts one unit's rate; a void puts the packs back and takes the money off. | `BRIEF.md:34` | pass | `medical-stock-returns.integration.test.ts` › A-2 |
| A-3 The amount in the form and in the message are always the same, also when the price changed meanwhile. | `BRIEF.md:35` | pass | `medical-stock-returns.integration.test.ts` › A-3 and "two people return …"; live: the price changed while the form was open, Reload, ₹450 shown and saved |
| A-4 No price anywhere: the form asks; ₹0 is never saved in silence. | `BRIEF.md:36` | pass | `medical-stock-returns.integration.test.ts` › A-4; live: the form asks, nothing saved |
| A-5 10 at ₹100 + 18% on top, received, all 10 returned: credit ₹1,180, due ₹0. | `BRIEF.md:37` | pass | `medical-stock-returns.integration.test.ts` › A-5; live: credit ₹1,180, due ₹0 |
| A-6 The next order for this medicine costs the same as the last one (₹1,180 for 10), with GST inside or on top. | `BRIEF.md:38` | pass | clinozy-fe `PurchaseOrderDrawer.test.tsx`; live: ₹1,180 with GST inside and on top |
| A-7 The margin uses ₹118; of ₹100 + 18% and ₹110 with GST inside, the ₹110 supplier is the cheaper one. | `BRIEF.md:39` | pass | `medical-stock-returns.integration.test.ts` › A-7 |
| A-8 Orders with GST inside, the order's own figures and the GST summary do not change. | `BRIEF.md:40` | pass | `medical-stock-returns.integration.test.ts` › A-8 and the GST suite |
| A-9 Old batches and supplier prices from "GST on top" orders carry the GST after the update; a second run changes nothing; right ones stay. | `BRIEF.md:41` | pass | `medical-stock-returns.integration.test.ts` › A-9 and "the previous release’s writes …" |
| A-10 10 ordered at ₹200 + 18%, 5 extra at ₹200: total ₹3,540, GST ₹540 in the order and the month's summary, "18% extra" on both lines. | `BRIEF.md:42` | pass | `medical-stock-returns.integration.test.ts` › A-10; live: ₹3,540, GST ₹540, "18% extra" twice |
| A-11 An order with GST inside gives the same total as before; a medicine not on the order keeps its own percent; the form shows the extra line's GST. | `BRIEF.md:43` | pass | `medical-stock-returns.integration.test.ts` › A-11; clinozy-fe `ReceiveGoodsDrawer.test.tsx`; live: GST inside ₹3,540 |
| A-12 An order changed meanwhile: a plain message with Reload and no code; Reload shows the new items without a browser refresh. | `BRIEF.md:44` | pass | `medical-stock-returns.integration.test.ts` › A-12; live: plain message, Reload, two rows |
| A-13 Batch and expiry of an unchanged medicine are kept after Reload. | `BRIEF.md:45` | pass | clinozy-fe `receive-form.test.ts`; live: batch and expiry kept |
| A-14 Goods are never received twice; a cancelled or received order is refused. | `BRIEF.md:46` | pass | `medical-stock-returns.integration.test.ts` › A-14 and "a change and a receive at once"; live: a colleague and a double click at once, stock 10 |
| A-15 25 tablets of a 10-pack read "2 packs + 5" in Credits, on screen and in the exported file. | `BRIEF.md:47` | pass | `medical-stock-returns.integration.test.ts` › A-15; clinozy-fe `useSupplierCreditColumns.test.tsx`; live: screen and exported file "2 packs + 5" |
| A-16 64 tablets read "6 packs + 4 in stock" in New purchase order and Receive goods; whole-pack medicines read as before. | `BRIEF.md:48` | pass | clinozy-fe `PurchaseOrderDrawer.test.tsx`; live: "6 packs + 4 in stock" on both lists, "8 in stock" for whole packs |
