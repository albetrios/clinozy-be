Status: ready
Kind: flow
Depends on: none

## Stories

- As a pharmacist I want my count to respect what was used meanwhile so that the stock stays true.
- As an owner I want old bills to say who billed us so that I can check them.
- As front desk I want to paste what I have and find the person.

## Rules

- A count is saved only when nothing moved since the person saw the stock (`operations.count-as-seen`); an old tab works as before (`quality.old-tabs`).
- A deleted item is named (`operations.deleted-item-named`).
- A bill says its names (`operations.bill-names`).
- Text is searched as typed (`operations.search-as-typed`).

## Acceptance criteria

- A-1, A-2, A-4, A-7, A-9, A-11, A-13, A-14 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
