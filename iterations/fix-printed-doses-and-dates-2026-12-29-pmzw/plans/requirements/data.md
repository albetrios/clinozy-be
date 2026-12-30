# Data requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.line-days` | NEW | A prescription's and a kit's line keep their days as a number, apart from the note | `BRIEF.md` › 48, 50 |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.line-days` | the first words of `remarks`, in the writer's language | `days`, 1–365; an older line is returned as it was written | PD2, PD3 |
