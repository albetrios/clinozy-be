# Data requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.retired-keys` | EXISTING | A session remembers the renewal key it retired last, as a hash | `BRIEF.md:7` |
| `data.first-name-not-blank` | CHANGED | A first name is a name or nothing, never blanks | `BRIEF.md:11` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.first-name-not-blank` | `""` is stored | a 400; `null` clears | LN11 |
