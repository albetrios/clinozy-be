# Data requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.retired-keys` | NEW | A session remembers the renewal keys it retired in the last minute, as hashes | `BRIEF.md:7` |
| `data.first-name-not-blank` | CHANGED | A first name is a name or nothing, never blanks | `BRIEF.md:11` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.retired-keys` | one previous key | every key of the last minute, at most twenty | LN5, LN8 |
| `data.first-name-not-blank` | `""` is stored | a 400; `null` clears | LN11 |
