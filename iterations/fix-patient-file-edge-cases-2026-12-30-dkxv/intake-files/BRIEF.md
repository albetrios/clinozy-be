# Brief — Text on the wrong patient, birth date, patient form: eleven bugs in the patient file

## What changes

Eleven bugs from "Clinozy QA · Bug hunt", iteration 10, by their number there.

- **62 — A patient's file starts empty.** Medicines, notes and drawers typed for one patient never show in, or save to, the next patient's file.
- **63 — The Age and Birth date chips never delete a birth.** The other box is filled from what is saved; a box nobody touched changes nothing.
- **64 — Repeat last Rx and a kit add to what is typed.** Typed medicines and advice stay; a medicine already typed is not added twice.
- **65 — A check-in's next treatment is planned again once the old one is fully billed.** What is skipped is said.
- **66 — The allergy warning knows the usual spellings.** Amoxiclav, co-amoxiclav, cotrimoxazole and the parts of a name with a dash.
- **67 — A refused file says why.** `.jfif` photos are accepted; Retry shows only where it can help.
- **68 — A form opens over a page its person may see.** Front desk can edit a patient; Front desk and Marketing can log a review.
- **69 — Allergies can be written.** In New patient, Edit patient and the Rx check panel; shown in the patient file. "Not asked yet" until someone asked; "No known allergies" once they did.
- **70 — A draft prescription is not printed as an approved one.** No Print on a draft; its preview says DRAFT.
- **71 — The side panel shows each person what they may see.** Only a member who works with bills alone gets the short one.
- **72 — "All paid" is said only by someone who sees every branch's bills.** Others read "Nothing due at your branch".

## Why

A medicine can be saved for the wrong patient, a birth date is deleted unseen, allergies are never warned about, and the front desk cannot do its work.

## Affected screens, entities and routes

- Screens: the patient file and its side panel, New prescription, prescriptions list and preview, New patient, Edit patient, check-in, review, the upload box
- Entities: patient, check-in, plan line, upload, invoice
- Routes: `POST /app/patients/{patient_id}/check-ins`, `POST /uploads`, `POST /app/patients`, `GET` and `PATCH /app/patients/{patient_id}`, `GET /app/invoices`

## Rules

- Typed text stays while a person moves inside one patient's file; "Discard changes?" still asks.
- An age a person typed is still approximate; clearing a filled box still clears the birth.
- A plan line still planned, next time, or accepted and not fully billed holds its treatment; a declined or fully billed one does not. The check-in is always saved.
- The allergy warning only warns. Members who may not see medical details never see, or change, allergies. Saving other fields never empties them.
- "No known allergies" and a list of allergies never stand together. An old patient with an empty list reads "Not asked yet".
- A wrong or dangerous file is refused as before.
- Staff of one branch still never read another branch's bills or amounts.
- Permissions do not change.

## Limits — the situations that can really happen after each fix

- **62:** slow internet — a save for Asha that ends after Bharat's file is open must not close or move Bharat's file. The browser's Back between two files.
- **63:** two people editing the same patient at once; an old patient whose birth date came from a typed age; a person born today a year ago (the age changes with the day).
- **64:** a double click on Repeat; Repeat after a kit that shares a medicine; an old prescription with no advice.
- **65:** two people saving a check-in for one patient at once; a retry of the same check-in; a plan line billed in part; a bill of it that was cancelled.
- **66:** none — a text check on the screen, nothing is saved.
- **67:** retry after a lost connection; a file whose name is right but whose content is not; old photos already saved.
- **68:** other roles (Front desk, Marketing, Accountant, Doctor); a link opened directly or after a reload.
- **69:** two people changing one patient's allergies at once; a double click on Add; other roles; old patients with an empty list; an allergy typed but not yet added when Save is pressed.
- **70:** old information on screen — a list still showing "Draft" after a colleague approved; the browser's own Print on a draft's preview.
- **71:** other roles (Front desk, Pharmacist, Marketing, Accountant); a part the server refuses must not read as "none".
- **72:** staff of one branch, of all branches, and Owner; a bill at a branch that is closed now; a clinic with one branch.

## Acceptance criteria

- [ ] A-1 After opening Asha, then Bharat, and typing for Asha, Bharat's new prescription, smart note, team note, four clinical boxes and the treatment, check-in and review drawers are empty.
- [ ] A-2 A save for Asha that is answered after Bharat's file opened is saved for Asha and leaves Bharat's file as it is.
- [ ] A-3 Birth date to Age and Save, and Age to Birth date and Save, keep the birth; typing a new one changes it; clearing a filled box clears it.
- [ ] A-4 A second person's edit of the same patient made meanwhile is never overwritten unseen.
- [ ] A-5 With three medicines and an advice typed, Repeat last Rx and a kit keep them, add only what is missing, once, also on a double click; an empty prescription is filled as before.
- [ ] A-6 After a fully billed peel, a peel from a check-in is planned and the page says "1 added to suggestions"; one still planned or billed in part is not doubled, also from two check-ins at once, and the page says it was already in the plan.
- [ ] A-7 A penicillin allergy warns for amoxiclav and co-amoxiclav, a sulfa allergy for cotrimoxazole and co-trimoxazole; Doxy 100 does not warn.
- [ ] A-8 A `.jfif` photo is saved; a name with ".." says "Rename the file and try again"; a text file named .jpg says why; Retry shows only for a failure that can pass.
- [ ] A-9 Front desk opens Edit patient from the list and from every page of the file; Front desk and Marketing open Log a review; after saving they are back where they were. Accountant still cannot edit; Front desk still cannot open Clinical notes.
- [ ] A-10 An allergy written in New patient, Edit patient or Rx check shows in the file, the side panel and the red band, warns on a matching medicine, and stops when removed. Accountant and Marketing do not see it.
- [ ] A-11 An old patient reads "Not asked yet"; one marked "No known allergies" reads so; the two never stand together, also when two people save at once.
- [ ] A-12 A draft has no Print in the list or in the drawer, and its preview and any paper made from it say DRAFT; an approved one prints without the word.
- [ ] A-13 Front desk sees phone, age, address, consents, next visit and dues; Pharmacist sees phone, age and consents; Accountant keeps the short panel; Marketing sees the person, and no visit or dues; Doctor and Counsellor are unchanged.
- [ ] A-14 Staff of one branch read "Nothing due at your branch" and "No invoices at your branch"; staff who see every branch read the full due, or "All paid · nothing due"; a one-branch clinic reads as before.

## Out of scope

- Every bug of the other iterations, brand names in the allergy check (a text match, not a drug database), and a missing Log a review button for Marketing (bug 165).
- New permissions or routes.
