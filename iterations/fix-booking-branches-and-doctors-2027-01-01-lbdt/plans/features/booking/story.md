# Booking

Status: ready
Kind: flow
Depends on: none

## Stories

- As front desk I want the form to start with the right branch, doctor and treatment length so that a visit is booked as the clinic set it up.
- As a doctor I want every visit booked with me to be at a branch where I work, so that I see it.
- As front desk I want a checked-in visit to say what can still change, and to save my note.

## Rules

- An offering is booked only where it is sold, and only while active (`access.offering-by-branch`).
- A doctor is booked only where they work (`access.doctor-by-branch`); taking them off says what is left (`operations.doctor-off-branch`).
- No time, doctor or length change after check-in (`operations.locked-after-check-in`).
- Every refusal is a plain sentence (`quality.closed-time-words`).

## Acceptance criteria

- A-1 – A-13 — intake-files/BRIEF.md › Acceptance criteria; A-14 – A-19 — the limits, [acceptance.md](../../acceptance.md)

## Work items

- every identifier in `requirements/`
