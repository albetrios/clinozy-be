# Operations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.count-as-seen` | CHANGED | A count is saved only against the stock the person saw | `BRIEF.md:7` |
| `operations.deleted-item-named` | CHANGED | A check refused for a deleted item names it | `BRIEF.md:16` |
| `operations.bill-names` | CHANGED | A purchase says its supplier and items, deleted ones included | `BRIEF.md:10` |
| `operations.search-as-typed` | CHANGED | A handle, an email and a mobile are found as people type or paste them | `BRIEF.md:12` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.count-as-seen` | a count replaces whatever is there | refused when the stock moved since | SN4, SN13 |
| `operations.deleted-item-named` | an internal code | the item's name | SN9 |
| `operations.bill-names` | ids only | names too | SN8 |
| `operations.search-as-typed` | dots taken out, spaces compared | read as a phone only when it is one | bugs 56, 58, 61 |
