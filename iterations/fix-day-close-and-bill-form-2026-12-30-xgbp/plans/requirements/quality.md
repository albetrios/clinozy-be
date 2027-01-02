# Quality requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `quality.close-concurrency` | NEW | Cash written while a close is sent, two closes, a reopen while the auto-close runs and a close next to the following day's carry never interleave or lose a count | `BRIEF.md` › Rules |
| `quality.past-records` | NEW | A closed day, a recounted opening and an older bill's figures never change; old events and old bills are only filled once | `BRIEF.md` › Rules |

## Before → after

none — every requirement here is NEW.
