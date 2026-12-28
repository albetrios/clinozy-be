# Data requirements

Diagrams: [`../db-changes.md`](../db-changes.md).

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `data.sessions-kept` | CHANGED | A kept line keeps its package's sessions; only a changed quantity or service moves them | `BRIEF.md:8` |
| `data.credit-state` | CHANGED | A credit's state follows the payment that settled it, also after an undo entry is deleted | `BRIEF.md:11` |
| `data.package-end-date` | CHANGED | A package's end date follows the bill's date unless set by hand, by the days it was sold with | `BRIEF.md:12` |
| `data.old-records-repaired` | NEW | The records the bugs left wrong are right after the deploy, where the right value is known | the user ([LO29](../decisions.md)) |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.sessions-kept` | rebuilt from a rounded number per unit | the stored number | LO8 |
| `data.credit-state` | "given back" after any undo entry is deleted | the state before the undo | LO15 |
| `data.package-end-date` | the first bill date's | the current bill date's | LO10, LO11, LO33 |
| `data.old-records-repaired` | as the bugs left them | as the payment ledger says | LO30–LO32, LO35 |
