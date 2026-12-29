Status: ready
Kind: flow
Depends on: none

## Stories

- As a patient I want my treatment's name read only by who treats me so that it stays private.
- As the doctor I want to call back only patients who need it so that nobody is called for nothing.
- As the front desk I want a finished call to stay finished, and every booking to hold its doctor's time.

## Rules

- A hidden text is hidden wherever it is copied (`access.task-reason`).
- A task follows its record (`background.call-back-follows-record`, `background.finished-stays-finished`).
- A booking holds an active doctor's time (`operations.active-doctor`, `operations.moved-walk-in`, `data.old-visits-repaired`).
- An undo leaves the visit as it was (`operations.undo-restores-status`).
- A date the clinic cannot have is refused in words (`quality.far-date`).

## Acceptance criteria

- A-1 – A-7, A-9 — intake-files/BRIEF.md › Acceptance criteria (A-8 is the website's)

## Work items

- every identifier above
