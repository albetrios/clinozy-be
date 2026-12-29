# Brief — Lane seven: eight edge-case bugs around branches, lists and records that fail to load

## What changes

Eight bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **29 — A closed branch leaves the branch choice.** Lists, Today, Payments, Tasks and the calendar are filtered by the open branches of the header's choice only. When the chosen branch closes, everything open shows again.
- **30 — A branch with coming visits is not closed silently.** Closing it is refused with the number of coming visits: "Adajan has 2 coming visits. Move or cancel them first." Staff keep seeing the records of a branch they work at after it closes.
- **35 — A refused branch save changes nothing.** A branch and its team are saved together, or not at all.
- **75 — A list that cannot load says so.** With nothing to show, the page has the reason and "Try again" in place of its empty text; the message no longer promises a last copy there is none of.
- **83 — A record that cannot be opened says so.** The panel shows the error with "Try again" in place of endless grey lines; a cut link says "not found".
- **89 — Save branch keeps what was typed.** A holiday, room or machine typed but not added is saved with the branch; a half-filled one is pointed at and nothing is lost.
- **93 — Phones and addresses read in their own order in Arabic**, on the Branches page as in the other lists.
- **97 — No access is called no access.** A member without the right to a room reads "you don't have permission", never "connection dropped", and gets no Retry.

## Why

Staff trust an empty list, a saved team or a saved holiday. Each of these bugs shows an empty day, loses a booked patient, a doctor or a holiday, or sends staff to check an internet line that works.

## Affected screens, entities and routes

- Screens: every list room (Appointments, Patients, Leads, Tasks, Today, Payments, Medical, Clinic stock, Offerings, Users, Branches), every drawer a link opens, the branch drawer, the header's branch picker
- Entities: branch, branch member, membership preference, appointment; every branch-scoped record's visibility
- Routes: `PATCH /branches/{branch_id}`, `GET` and `PATCH /memberships/me/preferences`; the reads of every branch-scoped record

## Rules

- Coming visits are the scheduled and confirmed ones from today on, in the clinic's own day.
- What a member may see depends on where they work, not on whether the branch is still open. Pickers offer open branches only.
- Nothing new is booked at, or filed under, a closed branch by a member who sees only their own branches.
- A branch save is refused as a whole: name taken, someone else's change, a default who does not work there, coming visits.
- A failed read never looks like an empty one, and its message gives the true reason.
- Permissions, routes and the success answers do not change; `PATCH /branches/{branch_id}` takes one more optional field.

## Acceptance criteria

- [ ] A-1 With only Adajan chosen and Adajan closed, the owner's Appointments (Agenda, Day, Week, Month), Tasks, Today, Payments and Medical payments show the open branches' records at once, without a reload; with two of three chosen, the one still open stays chosen.
- [ ] A-2 The preferences read never answers a closed branch, for any role; closing or reopening a branch removes it from every member's saved choice.
- [ ] A-3 Closing a branch with coming visits is a 409 that names the branch and the number, in the reader's language, and changes nothing; the branch drawer shows it at Status and keeps the draft. Past, cancelled, completed, no-show and deleted visits do not count; once the visits are moved or cancelled the branch closes.
- [ ] A-4 A booking and a close at the same moment never leave a coming visit at a closed branch.
- [ ] A-5 A front desk member and a doctor of a branch that is already closed see its visits, tasks, leads, bills and payments, and can move or cancel its visits.
- [ ] A-6 A branch save that is refused for any reason leaves the team, the default people and every field as they were; a save that passes writes both. Invited and paused people stay on the team.
- [ ] A-7 Every list that fails with nothing to show has the reason and "Try again" in place; "Try again" loads it; a list with rows on screen keeps them. Appointments' four views, Patients, Leads, Users, Branches, Medical and Clinic stock included.
- [ ] A-8 Every record drawer that fails to load shows the error with "Try again", which opens the record once the server answers; a malformed id is "not found" and back to the list.
- [ ] A-9 Save branch with a filled holiday, room or machine row saves it; with a half-filled row it stops at that row and saves nothing; when the row is refused after the branch was saved, the drawer stays open, says so and keeps the text.
- [ ] A-10 In Arabic the Branches list shows "+91 98765 43210" and "5 Lake Road" as typed; every other place that prints a phone or an address does too.
- [ ] A-11 A front desk member who opens a Medicines link lands in their first room and reads that the page is not open to them, without "connection dropped" and without Retry; a doctor who opens a Clinic stock link too.

## Out of scope

- Every other bug of the list, new permissions, new screens, a new table or column.
