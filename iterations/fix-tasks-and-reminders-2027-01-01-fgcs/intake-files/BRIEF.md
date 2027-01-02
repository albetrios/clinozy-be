# Brief — Tasks say what is true: the amount left, one reminder per bill, the right patients, every name, the closing note and the whole text

Iteration 16 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 94, 99, 125, 129, 132, 133, 134, 138, 141 and 144, by their number there.

## What changes

1. **Bug 125 — An open payment task shows what is still due.** At each rules run an open or snoozed `payment_due` task takes the bill's live due into its words ("₹1130.00 due from Meera"), and a `settle_by` task the credit's live amount left ("Get back ₹700 from …"). Same task: owner, snooze and due time stay. A finished task keeps the words it had.
2. **Bug 134 — One payment reminder per bill.** A part payment, a remark or any other edit of the bill is the same debt: it opens no new `payment_due` task and sends no new reminder. A new bill gets its own. When a task closed because the bill was paid in full and the bill is due again later (a payment removed), a fresh one opens.
3. **Bug 132 — An old follow-up date no longer stops "Book the next visit".** Only a follow-up date still to come (today or later) keeps the `next_visit` task away. After "Set follow-up date" the task does not come back before that date.
4. **Bug 133 — "Retarget after" counts only bookings from today on.** A booking left Scheduled or Confirmed on a past day no longer keeps a lapsed patient off the Leads list.
5. **Bugs 94 and 99 — A person who left keeps their name.** The patient file (prescriptions and their print, treatments, visits, check-ins, team notes) and Tasks (rows, drawer, Done list, Today, "was …") show the name the clinic keeps for people who left. Pickers still offer only people on the team.
6. **Bug 138 — The closing note shows.** The note typed when closing a task shows under the answer in the closed task and in the Done list.
7. **Bug 141 — The whole task text can be read.** The open task shows its full text over more lines (part "1 · What" shows the text even without an extra note); on a phone a list row may take two lines.
8. **Bug 144 — The due time is never cut.** A date with a year ("Jan 4, 2028 11:30 AM") is readable in full in the list at 1280, 1440 and 1920 wide, in every language.
9. **Bug 129 — The "Collect feedback" rule says what it does.** "Let Clinozy handle" sends the question and closes the task; answers are read in the chat. All 11 languages.

## Why

The desk chases the wrong amount; patients get a new "still due" message for every part payment; patients who should be called back are forgotten; printed prescriptions lose the doctor; notes vanish; task text cannot be read on a phone; the Rules window promises a check that does not exist.

## Affected screens, entities and routes

- Screens: Tasks (list, drawer, Done, Rules window), Today, patient file (Prescriptions and print, Treatments, Visits, Check-ins, Team notes)
- Entities: task, invoice, pending credit, patient, appointment, lead, membership
- Routes: no route changes. The task-rules worker changes; the website reads `GET /app/memberships?include_ended=true` (exists).

## Rules

- Tasks stay one per rule per record; the run lock keeps two runs from doing a step twice.
- Patients who said STOP get nothing; a reminder goes out once per bill.
- A date still to come keeps the next-visit task away; patients without a date work as now; the "Follow-up due" list stays.
- A patient with a visit today or later, or without marketing consent, is not offered back; one patient never gets two open leads.
- People who left cannot be picked for new records or tasks; a name change still shows everywhere; lists open as fast as today.
- A task without a note shows no empty line; Hindi and Arabic notes read well; short tasks and other panels look as now; the due time and the person stay in the drawer head.
- Short due times stay at the right; the phone view stays.

## Acceptance criteria

- [ ] A-1 Bug 125: pay a part of a bill: the open task shows the new due after the next run; settle part of a credit: the title shows what is left; pay the rest: the task closes; task, bill and reminder show the same amount; a finished task keeps its words
- [ ] A-2 Bug 134: with "Let Clinozy handle" on, a part payment and a remark edit queue no new reminder; a second bill of the same patient gets its own; two part payments saved at the same moment still leave one reminder; a retried run queues nothing new
- [ ] A-3 Bug 132: old date + new visit + nothing booked opens the task; a date next week opens none; no date opens it as now; after "Set follow-up date" the task does not come back before that date
- [ ] A-4 Bug 133: last visit 40 days ago + a Scheduled booking 17 days ago is offered back; + a booking tomorrow is not; + nothing is offered back as now; a second run makes no second lead
- [ ] A-5 Bug 94: remove a doctor, print an old prescription: the name is there; the same in the list, the drawer, treatments, visits, check-ins and team notes
- [ ] A-6 Bug 99: remove a person: the Done list still shows the name, "was …" shows after their tasks moved, the person is not in the "Assigned" picker
- [ ] A-7 Bug 138: close a task with a note, open it from Done: the note shows, 280 letters in full; a task without a note looks as now
- [ ] A-8 Bug 141: a 78-letter task reads in full at 360 and 390 wide and on a laptop in the open task; 120 letters do not push the buttons away; "1 · What" shows the text without a note
- [ ] A-9 Bug 144: a due date with a year reads in full at 1280, 1440 and 1920 in every language; "Dec 30 11:30 AM" looks as now
- [ ] A-10 Bug 129: the Rules text matches what happens, in all 11 languages, and says answers are read in the chat

## Out of scope

- Reading a patient's rating answer and opening a call-back on 1 or 2 stars (a new feature); the other bugs of the list; tasks closed before this change keep their words.
