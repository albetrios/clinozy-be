# Brief — Smart notes that read what was meant, a medical store that keeps to its branch, a day close that shows its figure

Iteration 15 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 93, 100, 102, 103, 108, 117, 208, 211 and 216, by their number there.

## What changes

1. **Bug 93 — The smart note hears "no".** A word right after "no", "not", "denies", "without" (and the same words in every language of the app) in the same part of the sentence is not filed. "No itching but redness" files only Redness.
2. **Bug 100 — A medicine is matched by its own name, never by a common word.** "hair fall 2 months" adds the complaint Hair fall and no Hair Growth Serum; "hair growth serum at night" still opens the prescription with it; "flubolt" still finds Flubolt 400.
3. **Bug 102 — A note that could not be saved stays in the box.** "Added" is said only once the server has saved; when a save fails, the words come back into the box. The same for the four boxes in Clinical notes.
4. **Bug 103 — Arabic joined words are read.** "احمرار وألم وحكة" (redness and pain and itching) saves three complaints; a short word may carry و، ف، ب، ل، ك or ال in front of it. Words that are not understood stay in the box.
5. **Bug 108 — Day close shows the expected cash in full on a phone.** The small line may wrap; nothing is cut with dots at 390 or 360 wide.
6. **Bug 117 — "Reorder low stock" in a purchase order adds, never replaces.** Typed rows keep their quantity, free packs and price; low medicines not yet in the order come below; none twice.
7. **Bug 208 — Medical › Sales follows the branch picked at the top.** The list, its count, the CSV and "Send payment reminders" use the picked branch; "All branches" shows all.
8. **Bug 211 — Every prescription to fill can be reached.** "Prescriptions to fill" loads more as it scrolls, finds a patient by name or mobile and says how many wait. "Send payment reminders" gives the right number of people and the right total, also above 100.
9. **Bug 216 — A supplier's account shows the real state of a credit.** "Open" while unused, "₹X left" while part used, "Adjusted" once used up — the same as the Credits page.

## Why

The patient's record can say the opposite of what the doctor wrote, or lose words; a failed save loses typing; typed purchase rows are lost; sales and prescriptions are hidden or mixed across branches; an open credit looks settled; the figure to count against is cut off.

## Affected screens, entities and routes

- Screens: Patient file › Overview (Smart note, Clinical notes), Payments › Day close, Medical › Purchases (purchase order), Medical › Sales (list, CSV, payment reminders, prescriptions to fill), Medical › Suppliers (Account)
- Entities: patient clinical note, medical sale, patient prescription, supplier credit (read only)
- Routes: read the pharmacy queue of prescriptions (search by patient, how many wait), read the dues of medical sales (true totals); the sales list and dues by branch already exist

## Rules

- "itching and redness 2 weeks" still adds both; "hair fall 2 months, suggest PRP" still adds Hair fall and PRP; other languages still work; English "important" still gives no Tan.
- "start isotretinoin 20 and doxy" still opens a prescription with both.
- Chips still show at once while they are saved; a saved note leaves the box empty; pressing Add twice never adds the same thing twice.
- The desktop Day close looks as before; right-to-left languages stay right.
- "Reorder low stock" on an empty order, and from the Medicines page, work as today.
- The medicine stock stays one stock for the whole clinic; a person who may see only one branch still sees only that one.
- The newest prescription stays on top; a sold prescription leaves the list; the button hides when nothing waits.
- A used-up credit still says Adjusted; bills keep their due amounts; the rows keep their order.
- A website that was open before the change keeps working against the new server.

## Acceptance criteria

- [ ] A-1 "No itching, no redness, denies pain. Not melasma" adds nothing; "No itching but redness" adds only Redness; the same kind of sentence in another language adds nothing
- [ ] A-2 With Hair Growth Serum in the store, "hair fall 2 months" adds only the complaint and stays on the page; "hair growth serum at night" opens the prescription with it; the message counts 1 item
- [ ] A-3 Connection off for a moment: no "added" message, the note is back in the box; Add again saves every item once; the same in the four Clinical notes boxes; with a good connection nothing changes
- [ ] A-4 Arabic "احمرار وألم وحكة" saves three complaints; with commas still three; words not understood stay in the box
- [ ] A-5 ₹5,702.31 and ₹1,27,122.65 show in full in Day close at 390 and 360 wide; desktop unchanged
- [ ] A-6 Three typed rows stay with quantity, free packs and price after "Reorder low stock"; low medicines come below; a low medicine already typed is not added again
- [ ] A-7 Main picked: no sale of North in Sales, the count is Main's, payment reminders list only people who owe at Main; All branches: all again
- [ ] A-8 With 21+ waiting, all can be reached; typing a patient's name finds them; the number waiting is shown; it works on a phone
- [ ] A-9 With more than 100 people who owe, "Send payment reminders" shows the true number and total
- [ ] A-10 An unused credit reads Open, a half-used one what is left, a used-up one Adjusted; Account and Credits agree

## Out of scope

- The other bugs of the list. Changing any saved record, payment or credit. A smart note that asks the doctor to confirm before saving (a design change of its own).
