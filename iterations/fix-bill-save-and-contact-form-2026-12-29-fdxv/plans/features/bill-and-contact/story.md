Status: ready
Kind: flow
Depends on: none

## Stories

- As a patient I want the sessions I paid for to stay so that I can use them.
- As the front desk I want a wrong number to be refused, not deleted, so that messages reach the right person.
- As the front desk I want my typing kept when a save fails so that I do not type it twice.

## Rules

- The sale decides, not today's price list (`data.kept-line-sessions`, `data.package-by-sale`, `quality.two-at-once`).
- Nothing typed or stored disappears without a word (`operations.short-mobile`, `operations.contact-save`, `operations.preference-words`).
- What the bugs broke is repaired where proven (`data.old-records-repaired`).

## Acceptance criteria

- A-1 – A-13 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
