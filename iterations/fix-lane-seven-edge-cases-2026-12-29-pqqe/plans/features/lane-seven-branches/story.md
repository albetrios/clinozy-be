Status: ready
Kind: flow
Depends on: none

## Stories

- As the front desk I want the visits of a branch that closes to stay in my list so that no booked patient is turned away.
- As the owner I want to be told how many visits are left before I close a branch.
- As the owner I want a refused save to change nothing, the team included.
- As the owner I want my lists back when the branch I was looking at closes.

## Rules

- A branch closes only without coming visits (`operations.close-needs-no-coming-visits`, `quality.no-lost-visit-in-a-race`).
- What a member reads follows where they work (`access.closed-branch-records`).
- A branch and its team are one save (`operations.branch-and-team-together`).
- A saved choice holds open branches (`data.open-branch-choice`).

## Acceptance criteria

- A-1 – A-6 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
