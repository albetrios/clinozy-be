# Team, leads and store payments

Status: ready
Kind: flow
Depends on: none

## Stories

- As a manager I want to change a person's mobile without losing their branches, and be offered only what I may give.
- As any member but the owner I want to leave a clinic from Settings.
- As the front desk I want the leads and appointments lists to show what is true now.
- As the pharmacist I want every rupee the store got back in Medical › Payments.

## Rules

- Only what changed is saved (`data.branches-kept`, `quality.save-only-changes`, `data.invited-email-locked`).
- Nobody is offered what the server refuses (`access.grant-within-reach`, `access.leave-clinic`).
- A medicine bill's credit settled with money is the store's; a clinic bill's is not (`operations.store-payments-complete`).

## Acceptance criteria

- A-1 – A-8 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier in `requirements/`
