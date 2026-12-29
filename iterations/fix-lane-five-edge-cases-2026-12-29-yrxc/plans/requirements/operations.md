# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.discount-by-batch` | CHANGED | A sale's near-expiry discount applies to near-expiry packs only | `BRIEF.md:7` |
| `operations.discount-remove-leftover` | CHANGED | A bulk remove also clears a discount no pack uses any more | `BRIEF.md:7` |
| `operations.deleted-maker-is-none` | CHANGED | A medicine whose manufacturer is deleted has none | `BRIEF.md:8` |
| `operations.stock-level-sellable` | CHANGED | A stock level counts what can be sold | `BRIEF.md:9` |
| `operations.kept-batch-supplier` | CHANGED | A batch's supplier is checked only when it changes | `BRIEF.md:11` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.discount-by-batch` | the medicine's percent on every pack | by each pack's batch | LF5, LF6 |
| `operations.discount-remove-leftover` | only medicines with packs in the window | those and the leftover ones | LF8 |
| `operations.deleted-maker-is-none` | an object without a name | `null` | LF9 |
| `operations.stock-level-sellable` | all packs | unexpired packs | LF10 |
| `operations.kept-batch-supplier` | checked on every save | checked when set or changed | LF14 |
