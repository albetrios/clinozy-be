# Brief — Lane six (Appointments and tasks): eight edge-case bugs

## What changes

Eight bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **12 — A task does not tell a treatment's name to a role that may not read it.** Whoever cannot read a check-in's text sees the call-back task without its reason, and the task says the reason is hidden for their role. The same for an aftercare call, in the list, the drawer, the search and the CSV.
- **28 — A call-back closes with its review or check-in.** Deleted, or corrected so that it needs no call, its open task closes by itself; an undo brings both back; while it is still low, the task says the rating it has now.
- **33 — Nobody is booked with a doctor who is not active.** A new booking, a move, a copy and bringing back a cancelled visit are refused, and no free times are offered, until another doctor is picked.
- **34 — Undo of a check-in puts the visit's status back** — Unconfirmed stays Unconfirmed, Confirmed stays Confirmed.
- **37 — A walk-in moved to another day or time is a planned booking.** It holds its time: nobody else is offered or given it.
- **38 — The last day of the year 9999 is not a dropped connection.** The Appointments page opens as it does without a date.
- **50 — A finished visit task stays finished.** Confirm, Has arrived and Rebook come back only when the visit is moved or brought back, not for a note. The same for an aftercare call and a medical representative's visit, until their day changes.
- **80 — A note typed in a task is not lost without a question.** Closing the task asks "Discard changes?".

## Why

Private treatment names reach staff who may not read them, staff call patients for nothing or never call the ones who are not confirmed, two patients get one doctor at one time, and typed work is lost.

## Affected screens, entities and routes

- Screens: Tasks (list, task drawer), Today (work list, Arriving), Appointments (list, calendar, the appointment form in New, Edit, Reschedule and Copy)
- Entities: task, appointment, patient check-in, patient review, patient treatment, medical representative
- Routes: the reads of `tasks`; the create, change, copy, `slots` and lifecycle of `appointments`; the change, delete and restore of a patient's reviews and check-ins; the restore of `patients`

## Rules

- A text hidden on one record is hidden wherever the app copies it.
- A task the app made is open while its record needs it, and only then.
- A task a person finished stays finished until what it was about happens again.
- An undo leaves the visit as it was before what it undoes.
- Every booking to come holds its doctor's time.
- Records the bugs left wrong are repaired where the records prove what is right.

## Acceptance criteria

- [ ] A-1 Marketing sees the call-back and the aftercare task of a "Chemical peel for acne scars" without that name — in the list, the drawer, the CSV and a search for it — with "Hidden for your role"; the Owner, Doctor, Therapist and Front desk read it; a reason a person typed is shown to all.
- [ ] A-2 A 1-star review deleted, a 1-star review corrected to 5 and a "Worse, 2" check-in corrected to "Better, 9" leave no open call-back; corrected to 2 stars the task says 2/5; the undo of the delete, and of the patient's delete, brings the call-back back — but not one a person finished.
- [ ] A-3 After a finished Confirm task a note on the visit opens no new one, nor for Has arrived and Rebook; a moved visit and one brought back after a cancel are asked again; a remark on a session does not reopen its finished aftercare call, a new day for the call does.
- [ ] A-4 With the doctor suspended, a new booking, a move, a copy and bringing back a cancelled visit are refused naming the doctor, and no free times are offered; a note still saves; with another doctor the move saves; with the doctor active again all of it works. The Reschedule form says the doctor is not active and asks for another one.
- [ ] A-5 Check in and Undo leaves an Unconfirmed visit Unconfirmed and a Confirmed one Confirmed, on the server and on the card.
- [ ] A-6 A walk-in whose check-in was undone, moved to 4:00 PM of another day, takes 4:00 PM off the free times; a second booking there, and a second moved walk-in, are refused as taken.
- [ ] A-7 `/appointments?date=9999-12-31` opens the page with no error; the server answers 400 to that date and lists 31 Dec 2199.
- [ ] A-8 A task with a typed note asks "Discard changes?" on ×, Close, the backdrop, Esc, Back and a link that leaves it; Keep editing keeps the note; without a note it closes at once; picking an outcome, a snooze or a delete does not ask.
- [ ] A-9 Moved walk-ins of before the fix hold their time after the migration, unless another booking has it; call-backs of deleted and corrected records close on the next round; a re-run changes nothing.

## Out of scope

- Every other bug of the list (the other lanes), new permissions, new screens.
- The payment and pending-credit tasks (`payment_due`, `settle_by`): they still come back when the bill or the credit changes, because any change there may change the money owed.
