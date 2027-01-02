# Operations requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.close-on-seen-cash` | CHANGED | A close is refused when the expected cash moved since the person saw it, naming the new amount | `BRIEF.md` › 80 |
| `operations.undo-give-back` | NEW | A give-back from Pending is undone by deleting its refund on an open day (server path as today) | `BRIEF.md` › 79 |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.close-on-seen-cash` | closes on the count and any typed reason | refused (409) when the expected cash seen differs | DC2, DC3 |
