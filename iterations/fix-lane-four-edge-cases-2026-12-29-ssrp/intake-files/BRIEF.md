# Brief — Lane four (Patients): private notes, deleted patients, plan ideas, session numbers, plan lines

Lane 4 of "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", bugs 18, 20, 22, 23, 24 and 25, by their number there.

## What changes

1. **Bug 18 — The doctor's words stay with the people who may read notes.** A plan idea that comes from a clinical note says only "From the doctor's notes" to anyone who may not read clinical notes. The same words, kept as the "why" of a plan line when an idea is added, are hidden from them too.
2. **Bug 20 — A deleted patient's paid sessions are not lost.** The delete box says how many bought sessions are not used yet. What a person bought follows them: a new patient file for the same person — added by hand or opened at check-in — holds it, and so does the old file when it comes back. New patient offers to reopen the deleted file.
3. **Bug 22 — An idea fits the complaint.** Ideas read whole words. Hair fall is never answered with hair removal, and one kind of laser is not taken for another.
4. **Bug 23 — A deleted patient leaves every clinic-wide list** — prescriptions to fill and treatments — and comes back with the file.
5. **Bug 24 — Two live sessions of a package never share a number.** After an undo in the middle the next session takes a free number, also when a bill links a session recorded before. "Copy as next session" on an older session goes on from the last one.
6. **Bug 25 — A service is in a plan once,** also when two people, or a person and a check-in, add it at the same moment.

Records these bugs already left wrong are repaired where the records prove what is right.

## Why

Private medical words reach people who may not read them; a patient who paid ₹8,000 seems to have bought nothing; a doctor is offered the opposite of what the patient needs; the store works for a patient who was removed; two sessions carry one number; a plan and its total are too big.

## Affected screens, entities and routes

- Screens: the delete confirm of a patient (the Patients list, Edit patient), New patient (the room, a picker's quick-add), the Treatments table's row actions
- Entities: patient, contact, patient offering, patient treatment, plan line (patient offering suggestion), clinical note, prescription
- Routes: `GET /app/patients/{patient_id}/offering-ideas`; `/app/patients/{patient_id}/offering-suggestions`; `POST /app/patients`, `POST /app/patients/{patient_id}/restore`; `POST /app/appointments/{appointment_id}/check-in`; `/app/contacts`; `GET /app/patient-prescriptions`, `GET /app/patient-treatments`; `POST /app/patients/{patient_id}/treatments`; `POST /app/patients/{patient_id}/check-ins`

## Rules

- Reading a clinical note's words needs `patient:clinical_record:read`, wherever they are kept.
- One live file per person stays (P1); nothing clinical is ever purged (P7); a deleted file's clinical records stay with it.
- Who may delete a patient may bring them back (`patient:delete`), nobody else.
- A session's number is a label: the count of sessions left does not change.
- No permission, route or existing field changes; new fields are additions.

## Acceptance criteria

- [ ] A-1 Front desk, Accountant and Marketing read a patient's ideas: no word of a note or complaint, only "From the doctor's notes" with the service; Doctor and Owner read the reason as before
- [ ] A-2 An idea added to the plan by the doctor: Front desk, Accountant and Marketing read the line without its "why"; the Doctor reads it
- [ ] A-3 "Hair fall since 3 months" with Laser hair removal listed before PRP for scalp gives PRP for scalp; with hair removal alone, no hair idea
- [ ] A-4 "Constant itching on legs", "Skin thinning after steroid cream" and "No acne" give no idea; "Tan on arms", "Hairfall" and "Losing hair" do
- [ ] A-5 After two visits for a laser that is not hair removal, no hair-removal package is suggested
- [ ] A-6 A deleted patient's approved prescription and sessions are in no clinic-wide list nor its count; after a restore they are back
- [ ] A-7 Sessions 1, 2, 3; 2 undone; the next is 2 and the one after 4 — no number twice, one after another and at the same moment
- [ ] A-8 A session billed to a package later takes a free number too
- [ ] A-9 "Copy as next session" on session 1 of 3 records session 4
- [ ] A-10 Five adds of one service at the same moment: one saved, the rest `409 suggestion_exists`; with a check-in among them, still one line
- [ ] A-11 Deleting a patient with 4 unused sessions says so before the delete, at 375 and 1440 px; one with none shows nothing new
- [ ] A-12 After the delete, New patient on the same mobile and a check-in each open a file that holds the 4 sessions
- [ ] A-13 The old file restored after the newer one was deleted holds the sessions, those used meanwhile counted
- [ ] A-14 New patient on a deleted patient's mobile offers "Reopen file" to who may, and the reopened file has its history and sessions
- [ ] A-15 A person whose deleted file still has unused sessions cannot be removed from the contacts
- [ ] A-16 Old records: sessions sharing a number, doubled plan lines and sessions left on a deleted file are repaired by the deploy; a second run changes nothing

## Out of scope

- Every other bug of the list; the task list's check-in text (bug 12); merging two patient files' clinical records; a new permission.
