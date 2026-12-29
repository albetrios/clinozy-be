Status: ready
Kind: flow
Depends on: none

## Stories

- As the store keeper I want fresh packs at full price so that only old stock is sold cheap.
- As the cashier I want to see what can really be sold so that I do not fill a sale that is refused.
- As the store keeper I want a pack that comes back to be in the list so that it can be sold.

## Rules

- The near-expiry discount follows the pack (`operations.discount-by-batch`, `operations.discount-remove-leftover`).
- Stock levels count what can be sold (`operations.stock-level-sellable`).
- A medicine with stock is live (`data.stock-in-live-medicine`, `data.received-units`, `data.old-stock-repaired`).
- A deleted maker or supplier never blocks a medicine (`operations.deleted-maker-is-none`, `operations.kept-batch-supplier`).

## Acceptance criteria

- A-1 – A-11 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
