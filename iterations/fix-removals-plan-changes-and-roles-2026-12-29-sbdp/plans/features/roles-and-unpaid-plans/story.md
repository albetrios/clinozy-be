Status: ready
Kind: flow
Depends on: none

## Stories

- As an owner I want my change to a role to stay when a colleague changes another box so that nobody gets access back.
- As an owner I want to correct a wrong plan before I pay so that I pay for the right one.
- As an owner I want to know which card was refused so that I can use the other one.

## Rules

- One change, one permission (`operations.one-permission`).
- A paid plan is never dropped, and there is never a second live one (`integrations.unpaid-plan`).
- The payment set-up and the retry say what happened (`integrations.payment-received`, `integrations.card-named`).

## Acceptance criteria

- A-8, A-9, A-11, A-12, A-14, A-15 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
