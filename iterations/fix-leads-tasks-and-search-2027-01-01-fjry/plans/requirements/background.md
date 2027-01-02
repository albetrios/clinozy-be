# Background requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `background.rules-heal-owners` | CHANGED | Each task-rules run moves an open task whose owner can no longer open it to its role's list | `BRIEF.md:8`, `BRIEF.md:14` |

The piece itself is in [worker-changes](../worker-changes.md); it follows the rules every background work follows today.

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `background.rules-heal-owners` | a task on someone who cannot open it stayed | it moves on the next run | LT14 |
