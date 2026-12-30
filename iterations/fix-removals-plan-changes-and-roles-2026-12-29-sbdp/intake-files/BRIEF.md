# Brief — Removals that really happen, plans that can be changed before paying, one tick at a time

Iteration 7 of "Clinozy QA · Bug hunt" (28 Dec 2026), bugs 31, 32, 33, 35, 36, 37, 38, 39 and 40, by their number there. Bug 34 is not a bug (the owner's word).

## What changes

1. **Bug 31 — A confirmed removal is sent, whatever happens to the page.** Leaving, reloading or closing the page inside the ten seconds sends it at once instead of dropping it. Until the server has answered, the message says "Removing Farida…"; only then "Farida removed". The same for a cancelled invitation, Leave clinic and Delete role, in the Users room and in Settings.
2. **Bug 32 — A person's photo shows wherever the team is drawn:** the header, the account menu, the Users list, Settings › Members, Roles & access and the team lists.
3. **Bug 33 — "Go home" leaves a clinic that is gone.** When the server says the open clinic is gone, the website asks where the person belongs and opens that clinic, or the list of clinics, with a short message.
4. **Bug 35 — One tick changes one permission.** A box sends only what it changes, so another person's change stays; the screen then shows the role as the server has it.
5. **Bug 36 — Settings opens over the page as it is.** Search, filters, tab and day stay, from the account menu and Ctrl+K.
6. **Bug 37 — After paying, the page says so and turns active by itself.** "Payment received", no form, and the page looks again until the plan is on.
7. **Bug 38 — On an overdue plan the card you add is the card that pays.** A refusal names the card that was tried.
8. **Bug 39 — The form of an invited person says what the list says:** Invited, Invitation expired, Active or Inactive; a new user has no such badge.
9. **Bug 40 — A plan that is not paid yet can be changed or dropped.** Another plan, or monthly / yearly, replaces it; Cancel on the payment form leaves it. A plan whose payment did go through is never dropped.

## Why

A person who was let go keeps reading patients; two administrators undo each other's permissions without a word; a clinic that paid is told it did not; a clinic with a good card loses its plan; a wrong pick before paying cannot be corrected.

## Affected screens, entities and routes

- Screens: Users (Team, Roles & access, the user form), Settings (Members, Roles, Billing), the header, the account menu, Ctrl+K, the 404 page
- Entities: membership, invitation, role permission, subscription, payment method
- Routes: a role's permissions (one change at a time), a subscription's plan change, cancel, payment set-up and payment retry

## Rules

- Undo inside ten seconds brings the person back with roles, branches, leads, open tasks and default-doctor place, as today: nothing is sent until the ten seconds are over or the page goes.
- A removal started in one clinic never touches another clinic.
- "Copy access from" still replaces the whole list. Nobody gives or takes a permission they do not hold. Locked roles stay locked.
- A person without a photo, or whose photo cannot load, shows their letters.
- A wrong link inside a clinic that still exists stays a 404, and "Go home" from it stays fast. A suspended clinic keeps its own page.
- A clinic never has two live plans at Stripe. A bill is charged once. A paid plan changes as today, and keeps its card when another is added.
- A refused card keeps its reason and the form.

## Acceptance criteria

- [ ] A-1 Delete a person, then close the tab, reload, or open another page: the person is ended and refused; no "Action cancelled"
- [ ] A-2 Undo brings the person back as they were; the message says "Removing …" until the server answered
- [ ] A-3 Leave clinic, Delete role and a cancelled invitation behave the same, in the Users room and in Settings
- [ ] A-4 Switching clinic or signing out inside the ten seconds removes the person in the clinic it was started in, and nobody elsewhere
- [ ] A-5 A removal the page could not send (no internet, the browser died) is finished or told at the next start
- [ ] A-6 A photo shows in the header, the account menu and every team list; removed, or when it fails, the letters show
- [ ] A-7 Clinic deleted, or person removed: "Go home" opens the other clinic, or the list of clinics, with a message; a wrong link still goes home to the same clinic
- [ ] A-8 Two people, two boxes: both changes stay, also at the same moment, with no server error; the first screen shows the other change after a tick
- [ ] A-9 Two people, the same box: the last one wins; fast ticks in a row are all kept; "Copy access from" replaces the list
- [ ] A-10 A filter, a tab and a day survive Settings from each of the five menu rows and from Ctrl+K, on a computer and a phone
- [ ] A-11 After paying: "Payment received", no form, and the plan turns active without a reload, also when Stripe's message takes 20 seconds, after a reload, and back from the bank's check
- [ ] A-12 Overdue plan: add a good card, Pay now, the bill is paid once with it; the next automatic try uses it; a refusal names the card; a plan in good order keeps its card
- [ ] A-13 An invited person's form says Invited, or Invitation expired; a new user has no such badge; a joined person is as today
- [ ] A-14 An unpaid plan can be changed to another plan or cycle and then paid; Cancel leaves it; no page says an unpaid plan "stays until" a date
- [ ] A-15 A payment that lands at the same moment is never dropped, and there is never a second live plan

## Out of scope

- Bug 34 (the price per person) and the other bugs of the list; giving back leads and tasks after the ten seconds; people already kept by bug 31 in the past (nobody can tell a dropped removal from none).
