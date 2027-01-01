Status: ready
Kind: flow
Depends on: none

## Stories

- As the front desk I want + and × to change only that person so that a colleague who joined meanwhile stays on the lead.
- As a doctor's colleague I want an urgent call-back to reach someone who can open it so that an unhappy patient is called.
- As a member I want my answer and note kept when Clinozy closes the task at the same moment so that the Done list is true.
- As a counsellor I want a lead a colleague holds refused from "Claim it" so that nobody takes it without a word.
- As a doctor I want search to find the patient behind many leads of the same name so that I can write the prescription.
- As the owner I want tasks to leave a person who can no longer open them so that nothing sits where nobody sees it.

## Rules

- + and × change one person; a join changes the lead's version (`operations.lead-team-one-person`, `data.lead-join-bumps-version`).
- A task is owned only by someone who can open it, and the rules heal the rest (`access.task-owner-can-open`, `background.rules-heal-owners`); the clinic owner is told (`notifications.tasks-moved`).
- An answer whose record was just saved is kept (`operations.answer-after-rules-close`).
- A task done writes a line, shown to task readers only (`data.task-done-timeline-line`, `access.task-line-for-task-readers`).
- Undo on a Booked lead sends Follow-up (`operations.lead-undo-booked`).
- "Claim it" is the lead's claim (`access.task-claim-is-lead-claim`).
- Search asks only for people the role may open (`access.search-openable-only`).
- A refusal speaks plainly, with `details` (`quality.refusal-details`).

## Acceptance criteria

- A-1 – A-10 — intake-files/BRIEF.md › Acceptance criteria (A-9 the website's)

## Work items

- every identifier above
