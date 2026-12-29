# Brief — Saving a bill and the edit contact form: five bugs

## What changes

Five bugs from "Clinozy QA · Bug hunt" (28 Dec 2026), its iteration 3, by their number there.

- **11 — A short mobile is refused.** Edit contact never saves while a filled-in number is not a full mobile: the number is marked and the form stays open. The same in New lead, which uses the form. A saved number the form cannot type, such as a landline, is kept as it is.
- **12 — A bill keeps the package it sold.** A line that stays on a bill keeps the sessions it sold, whatever the item is marked as in today's price list.
- **13 — A package stays a package.** What was sold decides, not the sessions left on it: one cut down to 1 session stays on the Packages page.
- **14 — Edit contact closes after the save, not before.** A refused or failed save keeps the form open with everything typed; a colleague's change made meanwhile is brought in, not overwritten.
- **15 — A custom preference is kept whole or refused.** English letters and numbers, a number may come first; anything else is refused with a message and stays in the box.

Records the bugs already left wrong are repaired where the bill and the audit log prove what is right, and listed where they do not.

## Why

A patient loses paid sessions, a person's number is deleted and their messages go to someone else, or the desk types everything again — each without a word on screen.

## Affected screens, entities and routes

- Screens: Leads › lead drawer › Edit contact; New lead › New contact; the booking form's name and mobile; Edit invoice; Patient file › Packages, Overview, New treatment
- Entities: Contact, Invoice line, Patient offering
- Routes: change a bill and its preview; list, read and change a patient's bought offerings; create and change a contact

## Rules

- Taking a package line off a bill still takes the unused package away; changing the quantity still changes the sessions; a used package still cannot be removed.
- A single treatment never becomes a package; the sessions used and left stay the same; package lists and filters keep working.
- An empty extra number row is ignored; a number is removed on purpose with the ×; the main number stays the main number.
- A good save closes the form with "Contact updated"; Done pressed twice saves once; in New lead, Done only goes back to the form.
- The ready-made preferences stay; two equal ones are not added twice; at most twelve; old ones still show.

## Acceptance criteria

- [ ] A-1 A package (6 sessions, unused) whose item became a Product or a Consultation keeps 6 sessions after a change of the overall discount, and after a change of only the date, the team or the contact.
- [ ] A-2 A package whose item was deleted keeps 6 sessions after a discount; a normal bill saves as before; a line taken off takes its unused package; another quantity changes the sessions; a used package is not removed.
- [ ] A-3 A line that sold no sessions gets none when its item later becomes a package.
- [ ] A-4 A package of 4 set to 1 session stays on the Packages page with "1 left", can be picked in New treatment, and shows "Used up" after it is used.
- [ ] A-5 A single treatment is not a package, also when its item later gets more sessions.
- [ ] A-6 A discount saved at the same instant as a package's cut to 1, or as the item's change to Product, loses neither.
- [ ] A-7 Old records: a package cut to 1 is a package again; an erased package is back where proven and listed where not; a re-run changes nothing.
- [ ] A-8 Nine digits in the main or in the second number: Done shows an error on that number and nothing is saved, in Edit contact and in New lead; an empty row is ignored; two full numbers save and the main one stays the main one.
- [ ] A-9 A saved landline survives an edit of the name, in Edit contact and in the booking form.
- [ ] A-10 A number of someone else, no internet, a slow or lost answer: the form stays open with the typing and a message; a corrected number then saves; Done pressed twice saves once.
- [ ] A-11 A colleague saved the contact meanwhile: the typing stays, their other changes are brought in, and the next Done keeps both.
- [ ] A-12 "10 to 11 am only" is kept whole. Hindi, Gujarati, marks, one letter, over 40 letters and a thirteenth preference are refused with a message and stay in the box; Done does not save past a refused one.
- [ ] A-13 Every new text exists in the eleven languages, and the screens work at 375px and 1440px.

## Out of scope

- Every other bug of the list, new screens, new permissions, preferences in other languages.
- A package cut to 1 before this fix whose bill, price list and audit log no longer show it was one (accepted by the user).
