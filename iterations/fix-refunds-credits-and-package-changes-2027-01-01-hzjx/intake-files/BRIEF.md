# Brief — Money given back, credits used and packages sold stay true

Iteration 22 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 130, 145, 147, 148, 150, 151, 152, 153, 155, 185 and 207, by their number there. None is skipped.

## What changes

1. **Bug 145 — A package that is paid back is closed.** Giving money back for a package's bill takes away the sessions that go with it; a package may reach 0 sessions and then shows as cancelled, and no session can be recorded on it — on the page or on the server. Taking back a wrong refund gives the sessions back.
2. **Bug 130 — A sold package keeps the name it was sold under.** The patient's package shows the bill line's name, not the price list's name today.
3. **Bug 147 — A credit used on a new bill comes off the old bill.** When a credit that names a bill is used on another bill, the old bill's paid amount goes down by that amount (as Give back does), so it can never be paid out a second time. Undo brings both bills back.
4. **Bug 150 — "Got it back" for a short payment pays the bill it names.** The money goes on that bill, up to what it still owes; if the bill was paid meanwhile the app says so and takes nothing twice.
5. **Bug 151 — An advance shows and can be used on the next bill.** The patient file and the bill / Collect forms show the unused advance, with one tap to use it on the bill.
6. **Bug 152 — A retry after a lost answer never writes a payment twice**, also when the payment is dated an earlier day: the time is fixed once per form and sent the same on every retry.
7. **Bug 153 — A supplier's open credit is used when a bill becomes due again** after its payment is deleted, made smaller or reversed, oldest bill first.
8. **Bug 155 — A payment whose reversal was deleted can be reversed again.**
9. **Bug 148 — The refund of a medicine return is never removed alone.** Delete or Reverse of such a refund is refused with a clear message; an "Undo return" takes back the money, the stock and the mark on the sale together. The refund's mode can still be changed.
10. **Bug 185 — A round Final typed on a bill line stays exact.** ₹4,000 typed stays ₹4,000.00 on the bill, the print and the server, and ₹4,000 paid makes it fully paid.
11. **Bug 207 — The profit of a past medicine sale never changes.** The sale keeps the cost of what it sold at the moment of the sale.

## Why

Money is counted twice or asked for twice, a package paid back can still be used, a settled note leaves a bill due, a round price becomes an odd amount, and past profit and names move by themselves.

## Affected screens, entities and routes

- Screens: Payments (pending credits: Use on next bill, Give back, Got it back; Receive; Reverse; Delete), Patient file (Packages, Billing card), Invoice form (Final, Collect), Medical (Sales, Return medicines, Payments, Suppliers › Pay, margin column), Price list
- Entities: patient offering (package), invoice, invoice item, payment, credit note, pending credit, supplier credit, medical purchase order, medical sale line, medical sale return
- Routes: settle a pending credit, give back / refund, delete and reverse a payment, update a patient offering, record a treatment, create and update an invoice, read a patient's packages, read medical sales

## Rules

- Sessions already used stay on the file; a small money-back without a cancel keeps the sessions.
- A credit with no bill can still be used on a bill; Give back in cash still writes its credit note once; medicine returns kept as store credit are never counted twice.
- A Take with no bill stays "money back"; a Take from a supplier is not changed; money is counted once in the day close; undo (reverse) opens the note and the due again.
- An advance can still be taken with no bill and given back; it is counted once in the day close.
- Today's date behaves as today; two real give-backs of the same amount are still two; the order of the day's payments stays right.
- Undo right after a delete still puts the payment back; a supplier credit is never used for more than its amount; a clinic stock bill without credits works as before.
- Two people cannot reverse one payment twice; a reversed payment still says it is reversed.
- A refund that is not from a medicine return can still be deleted on its day; the 10-second Undo still works; a closed day never changes.
- The lowest price rule stays; GST is right on the lower price; a typed Disc % still works.
- New sales use the new rate and show their margin at once; returns take their share out; bills and dues stay as they are.
- New package sales use the new name and sessions; search and filters on packages still work.
- Past money records are never rewritten. A website that was open before the change keeps working against the new server.

## Acceptance criteria

- [ ] A-1 Package of 4 paid in full, all of it given back as "Package cancelled": the package shows 0 left and Cancelled; a session on it is refused on the page and by the server; 1 of 4 used keeps that 1; taking back the refund gives the sessions back
- [ ] A-2 "Hair pack of 4" sold, renamed to "Hair pack of 6" with 6 sessions: the old patient reads "Hair pack of 4" in the file and in last purchases, same as the bill; a new sale reads "Hair pack of 6"
- [ ] A-3 Credit ₹1,000 for bill A used on bill B: A shows ₹0 paid and ₹1,000 given back, the file says Paid ₹1,000, a second give-back for A is refused; ₹400 used leaves ₹600 to give back; undo brings both bills back
- [ ] A-4 Bill ₹1,000, paid ₹800, Take ₹200 for it, Got it back: the bill is paid; ₹100 leaves ₹100 due and ₹100 open; a bill already paid is said and not taken twice; the payment row shows the bill number
- [ ] A-5 Advance ₹5,000, then a bill of ₹14,160: the file and the bill / Collect forms show the advance; using it leaves ₹9,160 due and the advance is gone; the day's cash does not change
- [ ] A-6 Give back ₹400 dated yesterday, answer lost, Retry after a minute: one payment, the message says ₹400; the same for Got it back and for Pay
- [ ] A-7 Order ₹1,000 paid, credit ₹300 open, the payment deleted: the bill is ₹700 due, the credit is adjusted, Pay ₹700 opens ₹700; the same after a smaller payment and after a reversal; undo works
- [ ] A-8 Reverse, delete the reversal, Reverse again: it works, one live reversal, the bill and the day's cash are right; two people at once still make one reversal
- [ ] A-9 The refund of a medicine return: delete and reverse are refused with a clear message; Undo return puts back money, stock and the sale's mark together; the mode can change from Cash to UPI
- [ ] A-10 Final 4000 → ₹4,000.00; 12500 and 13000 exact; the print, list and server agree; ₹4,000 paid → fully paid
- [ ] A-11 The same batch bought again at another rate, units per pack changed, or the batch rate edited: an old sale keeps its margin; a new sale uses the new rate

## Out of scope

- Rewriting past bills, payments or sales that were already saved wrong (their money is never changed; where a stored cost is missing on an old sale, see the plan's decision). The other iterations' bugs.
