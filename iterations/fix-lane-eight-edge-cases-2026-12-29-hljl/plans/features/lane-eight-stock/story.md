Status: ready
Kind: flow
Depends on: none

## Stories

- As the store keeper I want everything that arrived to go into stock so that the shelf and the app agree.
- As the front desk I want to take back any pack we sold so that the patient gets exactly their money.
- As the therapist I want to use a tube gram by gram so that it is empty when it is empty.

## Rules

- What came is counted in packs (`operations.free-only-delivery`, `data.batch-counts-packs`, `quality.saveable-is-receivable`).
- Returns add up to the line (`operations.return-adds-up`, `operations.free-pack-return`).
- An undo leaves the stock as it was (`operations.undo-gives-back-what-was-taken`).
- An amount in the measure is exact (`data.exact-measure`, `data.old-stock-repaired`).
- One name, one record (`operations.one-new-name`).

## Acceptance criteria

- A-1 – A-5, A-7, A-8, A-12 — intake-files/BRIEF.md › Acceptance criteria (A-6, A-9 – A-11 are the website's)

## Work items

- every identifier above
