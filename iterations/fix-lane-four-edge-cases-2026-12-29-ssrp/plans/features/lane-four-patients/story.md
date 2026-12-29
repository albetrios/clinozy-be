Status: ready
Kind: flow
Depends on: none

## Stories

- As a patient I want what I told the doctor to stay with the people who treat me.
- As a patient who paid for sessions I want them there when I come back, whatever happened to my file.
- As a doctor I want an idea to fit the complaint so that I can trust it.
- As the store keeper I want only patients of the clinic in my queue.
- As a therapist I want every session to carry its own number, and a plan to name a service once.

## Rules

- Note words follow the notes' permission (`access.note-words`).
- What was bought follows the person (`data.bought-follows-person`, `operations.delete-warns`, `operations.reopen-file`).
- Whole words, one vocabulary (`operations.idea-fits`).
- A deleted patient is in no list (`operations.deleted-leaves-lists`).
- One number per live session, one line per service, also at the same moment (`data.session-number-once`,
  `data.plan-line-once`, `quality.same-moment`).
- Old records are repaired (`data.old-records-repaired`).

## Acceptance criteria

- A-1 – A-16 — intake-files/BRIEF.md › Acceptance criteria

## Work items

- every identifier above
