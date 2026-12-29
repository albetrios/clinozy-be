# Data requirements

Diagrams: [`../db-changes.md`](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.bought-follows-person` | CHANGED | What a person bought is on their live patient file, whichever file it was sold on | `BRIEF.md:10` |
| `data.session-number-once` | CHANGED | Two live sessions of one package never share a number | `BRIEF.md:13` |
| `data.plan-line-once` | CHANGED | One line holds a service in a patient's plan, whoever adds it and when | `BRIEF.md:14` |
| `data.old-records-repaired` | NEW | The records the bugs left wrong are right after the deploy, where the right value is known | `BRIEF.md:16` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.bought-follows-person` | stays on the file it was sold on, deleted or not | moves to the live file | LF6 |
| `data.session-number-once` | the count of used sessions | the count, else the lowest free number | LF16 |
| `data.plan-line-once` | checked, then written, with nothing between | checked and written while the patient is held | LF17 |
