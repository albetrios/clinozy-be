# Brief — Printed doses, dates and days: ten bugs

## What changes

Ten bugs of iteration 8 of the clinic's bug list ("Clinozy QA · Bug hunt"), by their number there.

- **41 — A printed dose never turns round.** The papers are English: digits 0-9, day/month/year and left to right, whoever prints them.
- **42 — An exported date is a date.** A follow-up is written `2026-12-29 18:30` in the clinic's time, never "Tomorrow"; so is every other date a table exports.
- **43 — One tube stays one tube.** A cream, gel, lotion, serum or shampoo typed with days keeps quantity 1 unless the doctor writes a number.
- **44 — Every paper has the clinic's number.** Whoever prints a prescription, the footer carries the phone and GST number of the patient's own branch; without a number the sentence is left out.
- **45 — A changed role never empties a form.** The open form stays while what the person may read is read again; who may no longer prescribe is told so.
- **46 — A new owner is told.** A lead given to someone else leaves one notification in the app with the person's name, which opens the lead.
- **47 — India is the starting region of English.** Day first, ₹1,41,600, and 5/1 typed is 5 January.
- **48 — One count of days.** Days are a number of their own; an older note is read in every language the website has.
- **49 — The date format is used.** The picked format writes the full dates of every page; ISO is year-month-day; a choice that does nothing is not offered.
- **50 — A note that fits is saved.** The note has its 200 letters to itself; a refused text is named at its medicine in plain words.

## Why

A patient reads the paper at home: a dose turned round, two counts of days or a missing phone number is read as it stands. Typed work is lost without a word, and a file opened another day says the wrong day.

## Affected screens, entities and routes

- Screens: Patient file › Prescriptions (the drawer, the preview, the print), the printed bill, sale and purchase order, Patients and the other exported tables, Leads › a lead, the notifications, Appearance & language
- Entities: patient prescription and prescription kit (their lines), patient, lead, notification
- Routes: the create, change and reads of `patients/{patient_id}/prescriptions` and `prescription-kits`; the reads of `patients`; the create and change of `leads`; the notification preferences and policies

## Rules

- Fix the whole cause, everywhere it can happen; every "Done when" and "must not break" of the cards holds.
- Nothing already saved is rewritten: an old prescription is read right, never changed.
- **Situations each fix must survive** (each proven by one small real test):
  - 41: every other screen language; an old note in another language on the paper.
  - 42: a viewer in another time zone.
  - 43: an old line saved with the wrong count, picked or repeated.
  - 44: a patient of a branch the printer does not work at; a closed branch; a branch without a number.
  - 45: the prescribing right itself taken away; the re-read refused, failing or slow; a draft open for editing.
  - 46: two people assigning at the same moment; a double click or a retry; assigning oneself; a new owner who left.
  - 47: a device that already saved the American start; a person who chose another region.
  - 48: old notes in any language, with two counts, or an Arabic "one day"; a tab still on the old version.
  - 49: a saved choice that is no longer offered; a right-to-left screen.
  - 50: an old draft whose days are in its note.

## Acceptance criteria

- A-1 (41) On an Arabic screen 1-0-2 prints 1 - 0 - 2 and 2-1-0 prints 2 - 1 - 0, left to right; every date, quantity and amount of every paper has the digits 0-9; two people with two languages print the same paper; amounts keep two decimals; the dose picker of the Arabic screen is as it was.
- A-2 (42) The exported file has a full date with its year for each follow-up in the clinic's time, nothing for a patient without one, and no hidden direction marks; Updated stays a full date; Offerings' Updated is one too; the list keeps its short words.
- A-3 (43) `clindac gel hs 30d` gives 1 in the line and in the Pad; `x2` gives 2; a tablet `1-0-1 5d` gives 10; the gel picked again for the patient gives 1; the days stay on the line and the paper.
- A-4 (44) The paper is the same for the owner, a doctor, a therapist, a counsellor and a pharmacist, with the phone of the patient's own branch; without a number there is no sentence; the rest of the branch stays unreadable.
- A-5 (45) An unrelated right taken away leaves the medicines in a new prescription and in a draft; the prescribing right taken away says so; what the person may no longer read leaves the screen; a right given keeps the form.
- A-6 (46) The new owner has one unread notification with the person's name that opens the lead; assigning oneself sends none; the old owner stays involved and the hold starts again.
- A-7 (47) In a new browser in English a bill of 5 December prints 05/12/2026, 5/1 typed offers 5 January and amounts read ₹1,41,600; a person who chose the United States sees month first; other languages keep their own style; `5 Jan` and `2027-01-05` still work.
- A-8 (48) Written in Hindi and repeated in English, 7 is lit; 10 then saves 10 days alone; the same from Hindi to German; an old `7 days` is still read, the note after the days stays, the paper shows the days.
- A-9 (49) With ISO the sample shows 2026-06-25 and a bill date in Purchases 2026-12-28, also after a reload; every offered choice changes something; Today, Tomorrow and Mon stay; the 24-hour and region choices work as before.
- A-10 (50) A 200-letter note with 30 days is saved; a text the server refuses is named at its medicine in plain words; the paper shows days and note together.

## Out of scope

- The other iterations of the bug list, and the follow-up date of a prescription, which no screen fills yet (190).
