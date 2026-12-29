Status: ready
Kind: flow
Depends on: none

## Stories

- As the owner I want to hand my clinic to a person who can open it so that it is never locked.
- As a manager I want a role I give to work so that nobody stands before closed pages.
- As a member I want the switches to say what I will get so that I can turn it off once.

## Rules

- The owner is an active member (`access.owner-can-open`, `background.owner-never-suspended`, `data.owners-repaired`).
- Nobody live holds a deleted role (`access.no-deleted-role`, `data.roles-repaired`).
- What the list offers can be saved (`access.key-holds-the-list`).
- The switches show what is sent (`notifications.real-state`).

## Acceptance criteria

- A-1 – A-8 — intake-files/BRIEF.md › Acceptance criteria (A-9 – A-12 are the website's)

## Work items

- every identifier above
