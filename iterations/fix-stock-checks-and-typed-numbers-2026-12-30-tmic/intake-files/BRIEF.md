# Brief — Counts that keep every use, numbers read as they are written, bills that keep their names

Iteration 9 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 51 to 61, by their number there.

## What changes

1. **Bug 51 — A count never undoes a use.** Stock check, Adjust count and Edit item › In stock send the figure the person saw together with the count. If the stock moved in between, nothing is written over it: the person is asked to count that item again.
2. **Bug 52 — The quick line finds the quantity.** A number is first tried as part of a name; when nothing matches, it is the quantity.
3. **Bug 53 — An unclear comma is said, never guessed.** `1,000` in a purchase's Qty is already 1000; `1,00` still turns into 1 without a word.
4. **Bug 54 — An old bill keeps its names.** A purchase carries its supplier's and its items' names, also when they were deleted.
5. **Bug 55 — "Reorder low items" adds, never replaces.**
6. **Bug 56 — A pasted handle or email is found,** with its numbers and dots, with or without the `@`.
7. **Bug 57 — Stock check compares with the stock now:** read again when it opens and every minute while it is open.
8. **Bug 58 — A mobile is found as the page shows it,** in Suppliers and MRs, with spaces, `+91` or a leading `0`.
9. **Bug 59 — An amount is read the way the chosen language writes it.** German `1250,50` and `1.250`, French `1 250,50`.
10. **Bug 60 — One deleted item does not block a check;** the message has its name, never a code.
11. **Bug 61 — Arabic and Hindi digits can be typed and pasted** in every number, mobile and date box, and searched.

## Why

Stock used during a count comes back without a word; an amount can be read a thousand times too small; old bills lose their supplier; typed rows are lost; people who are in the list are not found.

## Affected screens, entities and routes

- Screens: Clinic stock (Items, Stock check, Adjust, Edit item, Purchases), Medical (Purchase order, Suppliers, MRs), Invoice, Payments, every number box, the contact, lead, patient and booking search
- Entities: stock item, stock movement, stock count, stock purchase; contact, supplier, MR (search only)
- Routes: save a stock check, log a movement, change an item, read purchases, the searches

## Rules

- A check with nobody using stock saves the same difference as today. Two people can count different items on one day. An item marked "Same as system" never changes the stock. Counts already typed stay when the figures are read again.
- Items of another clinic are still refused; a deleted item gets no new stock.
- "sunscreen 50" still finds Sunscreen SPF 50, "package 4" the package, "x4" works.
- 0.75 and 2.5 are taken as typed; 2,5 is never 25; `1,250.50` in English and Hindi stays 1250.50; sums (`1500+300`, `3x500`, `1.5k`) work; whole-number boxes stay whole.
- A deleted vendor or item cannot be picked for a new bill; a renamed one shows its new name; the list stays fast.
- "Reorder low items" on an empty bill, and the link that opens a new purchase with low items, work as today.
- Searches by name, by words in any order and by a number typed any way still work.
- A website that was open before the change keeps working against the new server.

## Acceptance criteria

- [ ] A-1 Count 9 of 10, a colleague uses 3, save: the stock is not written over; the app asks to count the item again; counted again, the saved change is the one on the screen
- [ ] A-2 Adjust count and Edit item › In stock behave the same way, and Edit item saves all or nothing
- [ ] A-3 A row filled with "Fill rest as matching" or "Same as system" makes no movement, whatever happens meanwhile
- [ ] A-4 Two people save a count of the same item at the same moment: one is saved, the other is asked to count again
- [ ] A-5 "chemical peel 4" gives 4 peels; "norazel 10" orders 10 packs of the medicine in the store; "sunscreen 50" one Sunscreen SPF 50; "peel package 4" the package
- [ ] A-6 Qty: 1,000 is 1000 and 1,500 is 1500; 2.5 is 2.5; 1,00 shows a message
- [ ] A-7 An old bill of a deleted vendor, with a deleted item, shows the names in the list, in Edit purchase and in the exported file; neither is offered in New purchase
- [ ] A-8 Two typed rows stay with quantity and price after "Reorder low items"; low items come below; none twice
- [ ] A-9 `@kavya.12.05`, `kavya.12.05` and an email with numbers and dots find the person, in all four lists
- [ ] A-10 A colleague's use shows in an open Stock check within a minute; a count of 10 against 8 shows "+2 piece" and is saved; an item received by a colleague can be used without a reload
- [ ] A-11 A mobile with a space, `+91` or a leading 0 finds the MR and the supplier; a name still does
- [ ] A-12 German `1250,50` and `1.250`, French `1 250,50`, English `1,250.50` are the right amounts on the button and in the books; an unclear one is said
- [ ] A-13 Delete a counted item during the check: the message has its name, the other counts stay and are saved next, no code on the screen
- [ ] A-14 `١٢٥٠`, `१२५०` and a pasted `١٬٢٥٠` give 1250; a mobile typed in Arabic digits is kept and finds the person

## Out of scope

- Correcting stock that a past check changed: nobody can tell which figure was right. The other bugs of the list. Medical purchase orders' names (their own bug, if any).
