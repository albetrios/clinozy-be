Status: ready
Kind: flow
Depends on: none

## Stories

- As a doctor I want the days of a medicine kept as a number so that my colleague in another language reads the same course.
- As a patient I want the clinic's number on every prescription so that I can call, whoever printed it.
- As a counsellor I want to be told when a lead is given to me so that the person does not wait.

## Rules

- Days and note never share one field (`data.line-days`).
- A paper's footer is the same for every printer (`access.branch-contact`).
- Each real change of owner is told once, never to the one who made it (`notifications.lead-assigned`, `quality.one-notice`).

## Acceptance criteria

- The server's half of A-4, A-6, A-8 and A-10 — intake-files/BRIEF.md › Acceptance criteria (the rest is the website's)

## Work items

- every identifier above
