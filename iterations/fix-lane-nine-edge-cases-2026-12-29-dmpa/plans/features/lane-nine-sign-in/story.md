Status: ready
Kind: flow
Depends on: none

## Stories

- As a clinic member on slow internet I want to reload as often as I like so that I stay signed in everywhere.
- As a person who reads Hindi I want a refused sign-in in Hindi so that I know what to do.

## Rules

- Repeats of one browser are not a theft (`operations.renew-repeat`, `data.retired-keys`, `quality.renewal-window`).
- A replay still ends every session (`operations.replay-ends-sessions`).
- Refusals are named for the website (`operations.sign-in-reasons`).
- A first name is never blank (`data.first-name-not-blank`).

## Acceptance criteria

- A-1 – A-3, A-9, A-14 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
