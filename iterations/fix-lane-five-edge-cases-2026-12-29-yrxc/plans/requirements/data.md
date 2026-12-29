# Data requirements

Diagrams: [`../db-changes.md`](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.stock-in-live-medicine` | CHANGED | A medicine that holds stock is a live one | `BRIEF.md:10` |
| `data.received-units` | CHANGED | Goods received count units, for a deleted medicine too | `BRIEF.md:10` |
| `data.old-stock-repaired` | NEW | Stock already in deleted medicines is back after the deploy | `BRIEF.md:10` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.stock-in-live-medicine` | stock could sit in a deleted medicine | the medicine comes back | LF11, LF12 |
| `data.received-units` | packs | packs × units per pack | LF13 |
| `data.old-stock-repaired` | hidden | in the list | LF15 |
