# Data requirements

The diagrams: [`../db-changes.md`](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.rate-with-gst` | CHANGED | A batch's and a supplier's rate is the cost of a pack with GST | `BRIEF.md:6` |
| `data.old-rates-corrected` | CHANGED | Old rates from "GST on top" orders carry the GST | `BRIEF.md:25` |
| `data.credit-units-per-pack` | CHANGED | A credit knows how many units its packs had | `BRIEF.md:9` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.rate-with-gst` | the bare rate of a "GST on top" line | the cost with GST | MS7 |
| `data.old-rates-corrected` | bare | with GST | MS13 |
| `data.credit-units-per-pack` | unknown | kept on the credit | MS12 |
