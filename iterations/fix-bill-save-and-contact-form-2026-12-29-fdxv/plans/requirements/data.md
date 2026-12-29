# Data requirements

Diagrams: [`../db-changes.md`](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.kept-line-sessions` | CHANGED | A line that stays on a bill keeps the sessions it sold; only another item or quantity changes them | `BRIEF.md:8` |
| `data.package-by-sale` | CHANGED | A package is what was sold with more than one session, or has more than one | `BRIEF.md:9` |
| `data.old-records-repaired` | NEW | Records the bugs left wrong are right where proven, listed where not | `BRIEF.md:13` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.kept-line-sessions` | today's price list decides | the sale decides | BF7 |
| `data.package-by-sale` | the sessions it has now decide | the sale decides | BF8, BF9 |
