# Brief — Visits, checkout and patient file: nine bugs from iteration 14

## What changes

Nine bugs from "Clinozy QA · Bug hunt", iteration 14, by their number there.

- **187 — Each visit card opens its own visit.** With two open visits on one day, "Open session", Checkout, Resume and an old `/visits/<id>` link open the visit they were pressed on; the visit screen shows its service and time.
- **73 — One invoice count per GST number and year.** Branches that share a GST number share one count; a branch with no GST number keeps its own count. Pharmacy bills use the same count.
- **95 — Delete is shown only to people who may delete.** Photos, reports, clinical-note chips and check-ins offer Delete and Remove only with "Patients · Delete".
- **159 — The visit page reads treatments and bills again.** On open, every minute while open, and right before "Create invoice from visit" decides there is nothing to bill.
- **163 — "Package session used" only for a real package.**
- **165 — Marketing and the front desk can log and read reviews.** From the patient file's Overview, without any medical note.
- **209 — The Activity column shows money events at once.** After a bill, payment, refund or credit.
- **189 — A paid visit goes to Pharmacy, or is completed.** Paid in full with a prescription still to give: Pharmacy with "Dispense". Paid in full with nothing to give: the visit is completed. Part paid: stays in Checkout.
- **193 — After saving a bill the page says what the saved bill says.** The due amount comes from the saved bill; saving waits for the new total.

## Why

A treatment can be recorded on the wrong visit, two bills can carry the same invoice number under one GST number, a patient can leave without a bill, a patient never reaches the pharmacy, and the screen says "paid in full" while money is still due.

## Affected screens, entities and routes

- Screens: Today (visit cards, Pharmacy lane), the patient visit flow, the invoice drawer, the patient file (Overview, Photos, Reports, Clinical notes, Feedback card, Activity column), print preview of a bill
- Entities: appointment (visit), invoice, record counter, branch, patient treatment, patient prescription, patient review, patient check-in
- Routes: `GET /app/appointments/{appointment_id}`, `POST /app/appointments/{appointment_id}/stage`, `POST /app/appointments/{appointment_id}/complete`, `POST /app/invoices`, `POST /app/payments`, `POST /app/medical-sales`, `GET /app/patients/{patient_id}/reviews`, `GET /app/patients/{patient_id}/check-ins`

## Rules

- Numbers already given never change; existing bills are never edited. Two bills at the same moment still get two numbers; a new financial year starts at 0001 on 1 April.
- A GST number changed later never repeats an old number; a branch that goes back to an old GST number continues its count.
- The server stays strict: only "Patients · Delete" may delete in the patient file. Removing a suggestion and a review stays with the roles that may do it today.
- Marketing and the front desk never see a medical note.
- A visit never goes back to an earlier lane. A visit with money still due stays in Checkout.
- A patient with one open visit works as today; "Start visit" still finds the open visit.
- Half-typed bills and messages stay when a page reads again; messages waiting to go out stay.
- More money than the bill is still refused; "Paid in full" still shows when it is true.

## Limits — the situations that can really happen after each fix

- **187:** two people at once (two staff each open one of the patient's two cards); old information on screen (a card whose visit was closed meanwhile opens nothing wrong); reload and old `/visits/<id>` links keep the visit; a hand-edited link for another patient's visit is not opened.
- **73:** two people at once (two bills at the same moment at two branches with one GST number); old data (numbers already given, and duplicates made before the fix, stay; new numbers come after them); other branches (another GST number, or none, keep their own count); a GST number changed and changed back.
- **95:** other roles (Owner and Admin keep Delete and Undo; a role given "Patients · Delete" on the Roles page sees it); a role changed while the file is open.
- **159:** two people at once (a doctor saves a treatment while the desk has the visit open); a colleague already billed the visit (the bill is shown, no second one offered); a double click on "Create invoice from visit".
- **163:** old data (a package bought earlier; a single treatment billed before the fix).
- **165:** other roles (Marketing and front desk see reviews; a role without review rights sees no button; Doctor and therapist keep their card in Clinical notes, no second card); Marketing never reads check-in notes.
- **209:** a half-typed message in the column and messages waiting to go out stay.
- **189:** two people at once or a double click (the server moves a visit forward only once); retry after a reload or a closed drawer (the visit moves when its flow opens again); old information (a prescription already given → completed, not Pharmacy); part payment stays.
- **193:** Ctrl+Enter right after a change (the save waits for the new total); the price changed by someone else while the drawer is open (the saved bill's due is shown); slow internet (the preview is late: the message still comes from the saved bill).

## Acceptance criteria

- Every "Done when" point of each bug in the QA report holds, proven on the running app.
- Every "What must not break" point still works.
- Each fix has a test that fails before and passes after.
- Each limit above is proven once by one small real test; "two people at once" by two real saves sent together to the server.

## Out of scope

- A doctor deleting their own item (the server rule stays as it is).
- Reopening a visit when a payment is refunded later.
- Changing invoice numbers or bills made before the fix.
