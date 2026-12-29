Status: ready
Kind: flow
Depends on: none

## Stories

- As the store keeper I want a return to be credited at what the clinic paid so that no money is lost.
- As the store keeper I want the received goods to match the supplier's bill so that nothing has to be corrected.
- As the store keeper I want to go on receiving after a colleague changed the order so that my typing is not lost.
- As the supplier I want to read how many packs and loose tablets came back.

## Rules

- One meaning of a buying rate: a pack's cost with GST (`data.rate-with-gst`, `data.old-rates-corrected`).
- The form and the server price a return alike (`operations.return-price`).
- One order, one GST choice (`operations.extra-item-gst`).
- A changed order is refused, never guessed (`operations.receive-changed-order`).
- Units read as packs and the loose rest (`data.credit-units-per-pack`).

## Acceptance criteria

- A-1 – A-16 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
