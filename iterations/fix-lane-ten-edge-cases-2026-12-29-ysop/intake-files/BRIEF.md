# Brief — Lane ten (Team and settings): eight edge-case bugs

## What changes

Eight bugs from "Clinozy QA · Round 1 · Edge Case Bugs (28 Dec 2026)", by their number there.

- **13 — A clinic always has an owner who can open it.** Handing the clinic over and suspending, removing, leaving or deleting the account of the same person run one after the other: whichever is second is refused. Clinics already left with a suspended or removed owner get the owner back.
- **14 — A removed person never comes back with a deleted role.** Bringing them back is refused with the role's name: bring the role back first, or invite the person again with another role.
- **15 — Nobody gets a role that is being deleted.** Giving a role and deleting it run one after the other: a role somebody just got cannot be deleted, a deleted role cannot be given. A role deleted under somebody who holds it comes back.
- **16 — An API key can hold every permission the form offers.** The limit follows the permission list instead of a fixed 50, and a name that is too long is stopped in the form.
- **41 — The notification switches show what is really sent.** A person who never chose sees the real state (Email and In-app on). What is always sent, or what the clinic decided, shows its real state and cannot be switched.
- **42 — Desktop notifications arrive.** With Desktop on, a new notice shows a desktop message while Clinozy is open in a tab the person is not looking at. The switch is on only when this browser may show them.
- **98 — Staff without billing access are told so,** instead of "Free plan".
- **100 — The API key form shows its error where the person is looking,** beside the field it is about, and moves there.

## Why

A clinic can be locked for good, staff can lose every page, the notification settings say the opposite of what happens, and forms refuse without saying why.

## Affected screens, entities and routes

- Screens: Settings › Users, Roles & access, Notifications, Integrations (Create an API key), Billing; the bell
- Entities: organization, membership, member role, organization API key, notification preference
- Routes: the change, removal, restore, leave and ownership transfer of `memberships`; the delete of `roles`; the create of `api-keys`; the read and save of `users/me/notification-preferences`; the delete of `users/me`

## Rules

- The owner of a clinic is always an active member of it.
- A live member never holds a deleted role.
- What a form offers can be saved.
- A switch shows what happens, not only what was saved.
- A page never states a plan it could not read.
- An error is shown on the visible part of the screen.

## Acceptance criteria

- [ ] A-1 Transfer to a person and, at the same moment, suspend, remove, leave or account deletion of that person: exactly one succeeds in every try, and the owner is always an active member. The automatic suspension after a downgrade never suspends the new owner.
- [ ] A-2 A clinic whose owner is suspended or removed opens again for its owner after the migration; a re-run changes nothing.
- [ ] A-3 Bringing back a person whose main or extra role was deleted is a 409 that names the role; it works once the role is back, and an invite with another role works at once.
- [ ] A-4 Giving a role (change, invite, bring back, or to the former owner at a transfer) and deleting it at the same moment: exactly one succeeds in every try.
- [ ] A-5 A role deleted while a live member holds it is back after the migration, unless a live role took its name; a re-run changes nothing. No answer of the API carries an internal role number.
- [ ] A-6 A key with every permission the form offers is saved; a code not in the list or listed twice is still refused.
- [ ] A-7 A person who never chose sees Email and In-app on and Desktop off; switching Team activity off once stops the bell message and the email; the other switches do not change and are not saved as choices.
- [ ] A-8 System and Security, and what the clinic's rules force or mute, show their real state, cannot be switched, and say why.
- [ ] A-9 With Desktop on and the browser's yes, a new notice shows one desktop message while the tab is in the background or another window is used, none while the person looks at Clinozy, none for old notices, and a click opens the notice.
- [ ] A-10 Desktop shows off when this browser may not show messages, and cannot be on while In-app is off.
- [ ] A-11 Front desk and Doctor in a clinic on Pro read that only people with billing access see the plan; the price list stays, with no plan marked as current. The owner still sees Pro; a personal workspace still sees Free.
- [ ] A-12 Create API key with no name, a name too long, or no permission shows the reason beside that field, on the visible part of the screen at 1280 and 390 wide, again on every press; a server refusal is visible too. The same holds for the webhook form.

## Out of scope

- Every other bug of the list (the other lanes); a "Bring back" button; push messages when Clinozy is closed; new permissions.
