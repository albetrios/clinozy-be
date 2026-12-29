# Data requirements

Diagrams: [`../db-changes.md`](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.exact-measure` | CHANGED | An amount in an item's measure is kept as that amount; an item used up is at 0 | `BRIEF.md:11` |
| `data.batch-counts-packs` | CHANGED | A batch holds up to 9999 packs, whatever one pack holds | `BRIEF.md:9` |
| `data.old-stock-repaired` | NEW | Stock the bugs left wrong is right after the deploy, where the movements prove it | the user ([LE14](../decisions.md)) |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.exact-measure` | a part of a unit, rounded to three decimals each time | worked out in the measure, kept to nine | LE10 |
| `data.batch-counts-packs` | 9999 units | 9999 packs | LE7 |
| `data.old-stock-repaired` | as the bugs left it | as the movements prove | LE14 |
