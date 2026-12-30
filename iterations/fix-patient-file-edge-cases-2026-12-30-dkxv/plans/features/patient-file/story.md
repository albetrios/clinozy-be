# Patient file

Status: ready
Kind: flow
Depends on: none

## Stories

- As a doctor I want each patient's file to start empty so that no medicine is written for the wrong person.
- As front desk I want to edit a patient and see their phone and dues so that I can do my work.
- As a doctor I want allergies written once and warned about every time.

## Rules

- What a file shows and saves belongs to that patient (`file.starts-empty`, `data.birth-kept`).
- A plan line fully billed does not hold its treatment (`operations.check-in-plans`).
- Nobody reads what their role or branch closes (`access.allergies-hidden`, `access.branch-dues-words`).

## Acceptance criteria

- A-1 – A-14 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier in `requirements/`
