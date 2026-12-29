# Brief — Every role can add files, Enter picks the right person, a task closes when its form is saved, pages stay in order

Iteration 4 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 16, 17, 18, 19 and 20, by their number there.

## What changes

1. **Bug 16 — Whoever may add a file to a record may send the file.** A photo, a report, a review, a bill: the right to add it to the record is enough to upload it and to confirm that own upload. The rest of "Manage uploads" (reading and deleting uploads, the logo, someone else's upload) stays as it is. The website says "Report uploaded" only when the files are in the report.
2. **Bug 17 — Enter never picks a person of the search before.** While the answer to the typed words is on its way, Enter waits for it and then picks its first person. The visit, lead, payment and patient searches, Ctrl+K and every searched list work the same.
3. **Bug 18 — A task whose answer opens a form closes when the form is saved.** A form closed without saving leaves the task as it was, in Tasks and in Today.
4. **Bug 19 — "Booked a visit" and "Rebooked" close the task when the visit already exists.** They change nothing on the lead: the booking does that.
5. **Bug 20 — Files keep the order they were picked in,** in a report, a review and a bill.
6. **Old records of bug 18.** Tasks closed as "Rebooked" or "Book next visit" with nothing booked come back, when the visit was in the last 30 days.

## Why

Doctors and therapists cannot store any photo or report and are told that they did; the desk books the wrong patient; a patient who missed a visit is forgotten; the right answer is refused with wrong advice; a lab report reads page 2, 4, 5, 3, 1.

## Affected screens, entities and routes

- Screens: patient file (Photos, Reports, Reviews), New patient, Send payment, New appointment, New lead, Receive payment, Ctrl+K, Tasks, Today, the appointment form, New check-in, New review
- Entities: upload, patient report, patient review, payment, task, appointment, lead
- Routes: `POST /uploads`, `POST /uploads/{upload_id}/confirm`; the website also reads `GET /app/appointments` and writes `POST /app/tasks/{task_id}/resolve` later than before

## Rules

- The right to add a file to a record is the record's own right: photos and reports `patient:update` with `patient:clinical_record:read`; reviews `patient_review:create` or `patient_review:update`; bills `payment:create` or `payment:update`; messages `contact_activity:create` or `contact_activity:update`.
- An organization that requires two-step sign-in requires it for uploads too.
- Front desk still cannot see or add clinical photos and reports; the private album stays hidden from who may not see it.
- A click on a person in view still picks that person; the list does not jump or go empty at each letter.
- Answers without a form close at once, as today. The form opens filled for the patient, as today.
- A task closes only for its own patient: a form saved for somebody else leaves it open.
- The lead stays "Booked"; "Not interested" and "Spam" work as today.
- Uploads stay three at a time; a retry adds a page once.

## Acceptance criteria

- [ ] A-1 Therapist, Doctor and Counsellor upload one photo and one report: both files are saved
- [ ] A-2 Front desk, Accountant, Pharmacist and Marketing attach a file wherever they may change the record; a role that may change none is refused
- [ ] A-3 Front desk is still refused clinical photos and reports; a person without "Manage uploads" is refused reading or deleting an upload and confirming somebody else's
- [ ] A-4 With two-step sign-in required, an upload without it is refused
- [ ] A-5 A report whose file was refused never says "Report uploaded"; it says what is missing
- [ ] A-6 "meena", a pause, "kshi" and Enter at once picks Meenakshi Iyer, in every person search and in Ctrl+K; so does a pasted mobile number; on slow internet too
- [ ] A-7 Enter with no match picks nobody; typing on, moving or leaving the box after Enter cancels the wait; a click picks the row in view
- [ ] A-8 "Rebooked", then the form closed: the task is open; saved: it is done with "Rebooked". The same for every answer that opens a form, in Tasks and in Today
- [ ] A-9 A form saved for another person, or a move that did not move the visit, leaves the task open; a task somebody closed meanwhile is no error
- [ ] A-10 "Booked a visit" with the visit already booked closes the task, the lead stays Booked, no second visit; without one the form opens
- [ ] A-11 Five pages of different size are saved 1, 2, 3, 4, 5, in a report, a review and a bill; also after a retry of page 1, and with two people adding at the same moment nothing is lost
- [ ] A-12 The repair brings back a task closed as "Rebooked" or "Book next visit" with nothing booked and a visit in the last 30 days, and no other; a second run changes nothing

## Out of scope

- The other bugs of the list; the order of pages in reports saved before (the picked order was never kept); files lost before (they never reached the server); a screen to reorder a report's pages.
