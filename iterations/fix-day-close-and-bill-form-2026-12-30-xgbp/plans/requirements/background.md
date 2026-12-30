# Background requirements

The list: [worker-changes.md](../worker-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `background.day-close-auto-close` | CHANGED | The auto-close leaves a day reopened in the last 24 hours, keeps its figures on the event and carries its count into the next open day | `BRIEF.md` › 77, 81, 82 |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `background.day-close-auto-close` | every open day two days old | not one reopened in the last 24 hours; figures kept; the next day's carried opening follows | DC5 – DC7 |
