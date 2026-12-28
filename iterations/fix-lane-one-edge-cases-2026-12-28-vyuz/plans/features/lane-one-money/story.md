Status: ready
Kind: flow
Depends on: none

## Stories

- As the front desk I want a bill to show what was really paid so that no patient is asked twice.
- As the store keeper I want undo to keep what we owe a supplier in the total.
- As a connected app I want a clear answer to a wrong date so that a person can fix it.

## Rules

- A payment and its undo entry cancel out (`operations.undone-payment-locked`, `data.credit-state`).
- A receipt stays with its payer (`operations.payment-stays-with-payer`).
- A kept line keeps what it was sold with (`data.sessions-kept`, `operations.deleted-service-line`, `data.package-end-date`).
- Wrong input is a 400 in plain words (`operations.date-years`, `operations.reference-message`, `quality.no-server-error-on-input`).
- A purchase needs its supplier (`operations.restore-needs-supplier`).

## Acceptance criteria

- A-1 – A-12 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
