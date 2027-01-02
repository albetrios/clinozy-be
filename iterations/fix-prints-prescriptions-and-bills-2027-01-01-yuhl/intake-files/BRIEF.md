# Brief — Prints that name every page, prescriptions that keep what the doctor wrote, bills and orders that say what happened

Iteration 18 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 97, 158, 160, 190, 197, 200, 210, 212, 214 and 215, by their number there.

## What changes

1. **Bug 97 — A removed store medicine never blocks a prescription.** Repeat last Rx, Copy prescription, Add from earlier, a saved kit and an open draft turn a line whose store medicine was removed since into an outside medicine with its written name; the server accepts such a line as an outside one, so a screen opened before the removal still saves.
2. **Bug 158 — Nothing typed in the Rx Pad is lost.** Save and Save & approve ask when the Pad still holds medicines not added ("Add and save" or "Save without them"); Cancel and × ask "Discard changes?" when the Pad holds text.
3. **Bug 160 — Every printed page names its paper.** Prescriptions, bills and purchase orders keep the letterhead room on every page, never cut a box in half, carry the name, number and date on every next page and the page number as `1/2`, `2/2` (`1/1` on one page); the Remark column is wider so 8 to 10 medicines fit one page.
4. **Bug 190 — The follow-up on the paper is the real one.** New prescription has a follow-up date, filled with the next booked visit; with none the printed line is left out instead of "Not scheduled".
5. **Bug 197 — A refunded bill says Refunded.** The invoice lists, the overview card, the preview and the print say "Refunded" or "Part refunded" with the amount given back and the credit note number.
6. **Bug 200 — The folded invoice row shows what is due.** On a phone and a narrow laptop the row reads "₹1,000 paid · ₹3,130 due"; a paid bill says nothing is due.
7. **Bug 210 — A used credit is never a received payment.** Its message says "your credit of ₹500.00 was used on invoice …", and its Activity line does not say "Payment received".
8. **Bug 212 — Goods that did not come look not bought.** The order page marks such a line "Did not arrive" with no amount, missing free packs read "free 0 of 2", and the print adds up only what came.
9. **Bug 214 — The "Short" notes can be read** in light and dark mode.
10. **Bug 215 — The order's note is printed.**

## Why

A doctor cannot repeat a prescription, a prescription loses medicines, a second printed page names nobody, the paper tells a patient there is no next visit, a refunded bill can be used as proof of payment, the desk reads ₹0 due, a patient is told the clinic received money it never got, and an order reads as if missing goods were bought.

## Affected screens, entities and routes

- Screens: New prescription (Repeat last Rx, Pad, drafts, kits), prescription print, patient invoices list, overview billing card, invoice preview and print, Medical › Purchases order view and print
- Entities: prescription and kit lines (server rule only), payment receipt messages and activity lines (server), invoice, purchase order (read only)
- Routes: create and change a prescription and a kit (a removed medicine accepted as outside); no new route, no new table, no new field

## Rules

- A medicine of another clinic is still refused; a live store medicine stays linked; an approved prescription never changes.
- "Add 3 medicines" works as today; an empty Pad never stops saving; allergy warnings check the Pad's lines too.
- A short print stays one page in the same place on letter paper; the table head still repeats.
- A follow-up date saved earlier still prints; an approved prescription's date never changes by itself; Copy prescription does not copy an old follow-up date.
- A refunded bill still owes nothing and gets no reminder; a normal paid bill still says Paid; undoing the refund makes it Paid again.
- The wide invoice table and its total line stay as they are.
- Real payments keep exactly one receipt message; a reversed payment gets none; messages already written stay as they are.
- The purchase bill, stock and GST summary do not change; an order not received yet still shows what was ordered.
- A website open before the change keeps working against the new server.

## Acceptance criteria

- Remove a store medicine, press Repeat last Rx, save: it saves and the line says Outside; the same for an open draft and a saved kit; another clinic's medicine is still refused.
- Three found lines in the Pad, Save & approve: a question, then four medicines or one as chosen; Pad text and Cancel: "Discard changes?"; an empty Pad saves at once.
- Nine medicines with notes: no box cut, page 2 starts below the letterhead room and names the patient, number and date, `2/2`; three medicines: one page, `1/1`; a 34-line bill and a 15-line order the same.
- Book a visit for 11 Jan, write and print: the paper says 11 Jan; a date set in the form prints; no visit and no date: no follow-up line.
- A fully refunded bill says Refunded in the list, the overview card and the print with the credit note; a part refund shows the amount given back.
- Unpaid and partly paid bills show the due on a phone and at 1280 with Activity open; a paid bill says nothing due.
- Cash ₹500 and a used ₹500 credit on one bill: one "we have received ₹500.00" and one "your credit of ₹500.00 was used"; running the rules again adds nothing.
- A line that did not arrive is marked with no amount; the lines add up to the total; the print total equals the paid amount; two missing free packs are named.
- "Short · 6 of 10" and "Lines that came short" reach a contrast of at least 4.5 to 1 in light and dark mode.
- An order's note is on its print; without one, "No additional notes".

## Out of scope

Every other bug of the list; past messages, bills, prescriptions and orders are not rewritten.
