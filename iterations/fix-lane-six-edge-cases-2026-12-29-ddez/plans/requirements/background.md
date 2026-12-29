# Background requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `background.call-back-follows-record` | CHANGED | A call-back is open while its review or check-in needs it | `BRIEF.md:8` |
| `background.finished-stays-finished` | CHANGED | A finished task stays finished until what it was about happens again | `BRIEF.md:13` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `background.call-back-follows-record` | open until an action is logged | also closed by a delete or a correction, open again by an undo | LS7, LS8 |
| `background.finished-stays-finished` | any change opens a new one | a new time or day does | LS9–LS11 |
