# Brief — People, branches, leads and payments: nine bugs of iteration 19

## What changes

Nine bugs from "Clinozy QA · Bug hunt", iteration 19, by their number there.

- **111 — Editing a person while a branch is closed keeps their branches.** With one branch open and another closed for a while, saving a small change (mobile, roles, hours) no longer rewrites where the person works.
- **119 — Changing only the mobile in a visit keeps the first and last name.** (Already fixed on main by #320 — checked again, then skipped.)
- **120 — The Age filter counts as a filter.** With only Age on and no match, Leads reads "No leads match" with Clear filters, and Clear filters removes Age too.
- **166 — The open Appointments page shows the other desk's work.** Bookings, cancellations and moves made elsewhere appear within about a minute, in Agenda, Day, Week and Month.
- **174 — The Team page only offers what the server allows.** Roles the viewer may not give are dimmed with one line why; people above the viewer open read-only with no Delete; a refused delete never reads "removed".
- **192 — Money got back from a customer on a medicine credit shows in Medical › Payments.** Every payment settling a credit of a medicine bill, both ways, and its reversal, in the list and its exported file.
- **204 — A stale team form never puts back old roles, hours or status.** (Already fixed on main by #310 — checked again, then skipped.)
- **205 — An invited person's email cannot be typed over.** The box is locked with "Wrong address? Delete this invitation and invite again"; "Saved" is never shown when nothing was saved.
- **206 — Every member who is not the owner can leave a clinic from Settings › Account.** Same question and the same 10-second Undo as on the Users page.

## Why

People lose their branch, managers are refused without reason, an invitation goes to a wrong address after "saved", most roles cannot leave a clinic, the desk books over a slot already taken, and the medicine store's money list is short.

## Affected screens, entities and routes

- Screens: Users (list, drawer, leave), Settings › Account, Leads list, Appointments (Agenda, Day, Week, Month), Medical › Payments and its export
- Entities: membership, invitation, role, lead, appointment, payment, pending credit
- Routes: `GET /app/medical-payments`, `GET /app/medical-payments/exports` (filter only); read as today: `PATCH /tenancy/organization/memberships/{membership_id}`, `POST /tenancy/organization/leave`, `GET /app/appointments`, `GET /app/leads`

## Rules

- The server's rule stays: nobody gives or takes rights they do not hold. The website only stops offering what the server refuses.
- A new person in a clinic with one open branch still gets that branch; with two open branches the branches are chosen as today.
- Only fields the person changed are sent; a save that changes nothing sends nothing.
- The owner is never offered Leave clinic.
- Credits of clinic bills stay out of the medicine store's list; nothing is listed twice; clinic Payments and Day close are unchanged.
- No new permissions, routes, tables or background work.

## Limits — the situations that can really happen after each fix

- **111:** old data — a person with no branch at all in a one-branch clinic; old information on screen — the branch reopened by someone else while the form is open.
- **119:** skipped (already fixed); two people renaming at once is already handled.
- **120:** old data — a saved link or bookmark that carries the age filter; a double click on Clear filters.
- **166:** two people at once — the other desk books, cancels or moves while the page is open; slow internet — a refresh still running is not doubled; a hidden tab makes no reads; an open form keeps what was typed; other branches stay out.
- **174:** other roles — a custom role with and without role reading, admin opening the owner; old information on screen — a person's role raised after the list loaded (the server still refuses; the refusal is shown, never "removed"); a double click on Delete.
- **192:** old data — payments recorded before the fix appear with no backfill; a reversal; a retry of the same settle (idempotent, one row); two people settling one credit at once (write path unchanged).
- **204:** skipped (already fixed); proven once live: a stale form is refused, a suspended person stays suspended.
- **205:** old data — an invitation already sent to a wrong address is deleted and invited again, freeing the seat; a double click on Save with no change.
- **206:** a double click on Leave; Undo, and a reload inside the 10 seconds; other roles — doctor, therapist, front desk, counsellor, pharmacist, accountant, marketing see it, the owner does not; a member of two clinics lands on the other one.

## Acceptance criteria

- [ ] A-1 Close North, change a North person's mobile, open North: they are still at North; a person of both branches keeps both; a new person gets the open branch.
- [ ] A-2 Age only with no match: "No leads match" and Clear filters; Clear filters removes Age and keeps the tab and sort; a clinic with no leads still reads "No leads yet"; a test fails when a new filter is forgotten.
- [ ] A-3 Two browsers: a booking, a cancel and a move made in one are seen in the other within about a minute, in Agenda, Day, Week and Month; no reads while the tab is hidden; the scroll place and an open form stay.
- [ ] A-4 A manager with Users create, edit and delete sees Doctor dimmed in New user with the reason, no Delete on a doctor's row, and never "removed" for a refused delete; an admin sees the owner's form read-only; owner and admin still manage everyone below them.
- [ ] A-5 Got it back ₹180 on a medicine bill's credit shows in Medical › Payments and its file, and so does its reversal; a clinic credit settled with money does not; nothing is listed twice.
- [ ] A-6 The email of an invited person cannot be typed over and a line says what to do; a new user's email box stays open; a joined person's stays locked; "Saved" never shows when nothing was saved.
- [ ] A-7 Doctor, therapist, front desk, counsellor, pharmacist, accountant and marketing each see Leave clinic in Settings › Account; the owner does not; Undo works; after leaving they land on their other clinic or the clinic list.
- [ ] A-8 Bugs 119 and 204 are checked again on the running app: still fixed.

## Out of scope

- Every bug of the other iterations; changing the server's grant rule; editing an invited person's email on the server.
