# Operations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.lead-team-one-person` | CHANGED | + and × on a lead's team change that one person | `BRIEF.md:7` |
| `operations.lead-undo-booked` | CHANGED | Undo of a close on a Booked lead opens it again, Booked while its visit is live | `BRIEF.md:11` |
| `operations.answer-after-rules-close` | CHANGED | A person's answer whose record step wrote completes the rules' own close and keeps the words, the note and the person | `BRIEF.md:9` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.lead-team-one-person` | the whole list, read when the lead was opened | one person added or removed (RC-1, RC-2) | LT5 – LT8 |
| `operations.lead-undo-booked` | Undo asked for Booked and was refused | Undo sends Follow-up; the server sets Booked while a visit is live | LT21 |
| `operations.answer-after-rules-close` | only the "booked" answers sent `record_saved`; the others were lost to a `409` | every answer whose record step wrote sends it | LT24 |
