# Brief — Booking, branches and doctors: eleven bugs in New appointment and Start visit

## What changes

Eleven bugs from "Clinozy QA · Bug hunt", iteration 13, by their number there.

- **105 — The clinic's own treatment wins over a built-in one.** Hydrafacial set to 90 minutes books 90 minutes and is linked to the offering; the built-in item shows only when the clinic has none of that name.
- **107 — The website follows the clinic's time zone.** Now, today, the red line and passed times use the zone set in Settings › Clinic.
- **114 — A click on an empty spot of the Day calendar fills the time.** The form opens with the clicked time, ready to book.
- **118 — A longer visit that no longer fits clears the time.** The server's refusal names the real reason in plain words.
- **156 — After check-in, what cannot change is locked, with a reason.** Type, Treatment, Doctor and Length; Reason and Notes still save.
- **162 — Start visit is made at the branch where the staff are.** Not at the branch written in the patient file.
- **198 — A treatment sold at some branches only is booked there only.** The server refuses it elsewhere, and refuses a switched-off one.
- **199 — New appointment starts with the branch's default doctor.** Never with an accountant.
- **201 — New appointment shows its branch.** A person with two or more open branches can see and change it.
- **202 — A doctor is booked only where they work.** The server refuses it elsewhere; taking a doctor off a branch says how many coming visits they still have there.
- **203 — A booked treatment keeps its name after it is switched off.** "Milk facial (not sold any more)".

## Why

A visit is booked for the wrong length, at the wrong branch, with a doctor who never sees it or with the accountant; a good time is refused; a checked-in visit cannot be corrected, and the messages use code words.

## Affected screens, entities and routes

- Screens: Appointments (Day calendar, New appointment, edit appointment), the patient file's Start visit and New treatment, Settings › Branches › People
- Entities: appointment, offering, branch, branch member, organization (time zone)
- Routes: `POST /app/appointments`, `PATCH /app/appointments/{appointment_id}`, `GET /app/appointments/slots`, `GET /app/branches/my`, `PUT /app/branches/{branch_id}/members`

## Rules

- No time, doctor or length change after check-in (routes-final 6.9 of the launch); Reason and Notes stay open.
- A doctor must work at the visit's branch; members whose role reads every branch (Owner, Admin) are bookable anywhere.
- An offering must be active and sold at the visit's branch on a new visit, and on a change only when the offering or the branch changes: old visits are never touched, and a visit whose offering was switched off later can still be moved.
- Taking a doctor off a branch is never blocked and changes no visit.
- An offering without a branch is sold everywhere. Old visits keep their name and length.
- Nobody can start a visit at a branch they do not work at.
- A doctor is never booked twice. A time a person already picked is never replaced. Clinics in India see no change.
- No message shows a code word such as `doctor_off`, `checked_in` or `branch_id`.
- Permissions do not change.

## Limits — the situations that can really happen after each fix

- **105:** old data — past visits keep their saved name and length; slow internet — the built-in twin is never picked while the clinic's list is still loading; a clinic item of the same name at another branch or switched off still hides the built-in one.
- **107:** other roles and branches — every member sees clinic time, whatever the laptop's zone; old information — a zone changed in Settings applies without a reload once the clinic profile is read again.
- **114:** double click — two quick clicks on two spots, the last spot wins; a reload keeps the time; a time already picked is never replaced.
- **118:** slow internet — the time is cleared only when the free times for the new length have arrived; two people at once — someone takes 6:30 meanwhile, the server answers in a plain sentence.
- **156:** old information on screen, two people at once — a form opened before check-in and saved after is refused in plain words; after a reload the fields are locked.
- **162:** other roles and branches — a North-only member starts at North; a member of both with North picked starts at North; with "All branches", the patient's home branch if the member works there, else the member's default; a double click starts one visit.
- **198:** two people at once — the owner switches the offering off or limits it to North while the desk books at Main, the server refuses; old information — a stale list on screen is caught by the server; old data — a visit whose offering changed can still be moved to another day.
- **199:** other branches — the branch picked at the top decides the default; old data — a default doctor who left or is inactive is skipped.
- **201:** other branches — with two or more branches at the top the form shows a branch picker, filled with a picked branch; old information — a branch closed meanwhile is refused by the server.
- **202:** two people at once — a doctor is taken off Main while the desk books them at Main, the server refuses; old data — visits of a removed doctor stay readable for the desk; Owner and Admin are bookable anywhere.
- **203:** old data — a deleted or switched-off offering on an old visit shows its saved name; a retry, or a saved note, keeps the treatment.

## Acceptance criteria

- [ ] A-1 With the clinic's Hydrafacial at 90 minutes, the list shows "Hydrafacial 90 min" once, the visit is 90 minutes long and linked to the offering; a clinic without offerings still books the four common treatments; search finds both kinds.
- [ ] A-2 With the clinic set to Dubai, the first free time shown can be booked, the red line shows Dubai time and no passed start can be tapped; India clinics work as before, also on a laptop in another zone.
- [ ] A-3 A click on 1:15 PM on Day shows "Book Wed, Jan 27, 1:15 PM"; closing and clicking another spot shows the new time, also on a phone; a link with a time opens with it; Copy still says "Pick a time".
- [ ] A-4 A 30-minute visit at 6:30 PM made 60 minutes, doctor ending at 7 PM, or at 11:30 AM with the next visit at noon, says "Pick a time"; 2:00 PM with free time after keeps its time; no message shows a code word; a real day off still says the doctor is off.
- [ ] A-5 On a checked-in visit Type, Treatment, Doctor and Length cannot be tapped and the screen says why; a doctor pick never wipes the locked time; Notes save; before check-in every field can change; no message shows `checked_in`.
- [ ] A-6 North staff start a visit for a Main patient, and it is at North and on the North board; with North picked at the top it is at North; nobody starts one at a branch they do not work at; no message shows `branch_id`.
- [ ] A-7 At Main the list and the New treatment form have no Pico laser toning, at North they do; the server refuses it at Main and refuses a switched-off one; a visit whose offering changed can still be moved; an offering without a branch is sold everywhere.
- [ ] A-8 With a default doctor, New appointment starts with that doctor, and with another branch at the top with that branch's; without one it never starts with an accountant or marketing person; the doctor can still be changed; a copied or moved visit keeps its doctor; a doctor clicked on Day wins.
- [ ] A-9 The form shows the branch and it can be changed; with North and South picked the visit goes to one of them, shows on the page, and "Booked" names the branch; with one open branch no branch is shown.
- [ ] A-10 At Main a North-only doctor is not offered, a direct call is refused in plain words, and the free times say the doctor does not work there; Owner and Admin are bookable anywhere; every booked doctor sees the visit.
- [ ] A-11 Taking a doctor off a branch says how many coming visits they still have there; nothing is blocked and no visit changes; the desk still reads the old visits.
- [ ] A-12 A visit of a switched-off or deleted treatment shows "Milk facial (not sold any more)"; new visits do not offer it; saving a note keeps the treatment.
- [ ] A-13 Every limit above is proven by one small real test, "two people at once" by two real saves sent together to the server.

## Out of scope

- Every bug of the other iterations, the same silent branch default in Receive payment (bug 194) and the bill (bug 149), and asking for the doctor when a walk-in starts (the walk-in takes a better default instead).
- New permissions, routes or tables.
