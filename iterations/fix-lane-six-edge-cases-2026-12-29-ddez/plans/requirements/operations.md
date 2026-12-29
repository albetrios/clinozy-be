# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.active-doctor` | CHANGED | A booking to come is with an active doctor | `BRIEF.md:9` |
| `operations.undo-restores-status` | CHANGED | The undo of a check-in leaves the visit as it was | `BRIEF.md:10` |
| `operations.moved-walk-in` | CHANGED | A walk-in moved to another time is a planned booking | `BRIEF.md:11` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.active-doctor` | saved | refused, naming the doctor | LS12–LS14 |
| `operations.undo-restores-status` | Confirmed | the status before | LS15, LS16 |
| `operations.moved-walk-in` | holds no time | holds its time | LS17 |
