# Data requirements

The tables: [db-changes.md](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.close-figures` | NEW | Every close and auto-close of a day keeps the counted cash, the expected cash and the reason it closed with, after a reopen too | `BRIEF.md` › 81 |
| `data.carried-opening` | CHANGED | A day's carried opening follows the count of the day before it when that day closes later | `BRIEF.md` › 77 |
| `data.bill-gstin` | NEW | A bill keeps the GSTIN of its branch from the day it was made | `BRIEF.md` › 76 |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.carried-opening` | taken once, when the day is opened | follows each later close of the day before, while the day is open; a recount never | DC7 |
