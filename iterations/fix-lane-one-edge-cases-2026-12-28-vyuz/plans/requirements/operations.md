# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.undone-payment-locked` | CHANGED | A payment with a live undo entry is neither changed nor deleted | `BRIEF.md:7` |
| `operations.deleted-service-line` | CHANGED | An open bill's line keeps a service deleted since | `BRIEF.md:9` |
| `operations.reference-message` | CHANGED | A deleted linked record's message is a plain sentence | `BRIEF.md:10` |
| `operations.payment-stays-with-payer` | CHANGED | A payment never lands on another contact's bill | `BRIEF.md:13` |
| `operations.date-years` | CHANGED | A date takes the years 1900 to 2199 | `BRIEF.md:14–15` |
| `operations.restore-needs-supplier` | CHANGED | A purchase comes back only while its supplier or vendor is there | `BRIEF.md:16` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.undone-payment-locked` | changed or deleted on an open day | refused | LO4 |
| `operations.deleted-service-line` | the whole bill refused | the line keeps it | LO9 |
| `operations.reference-message` | "{{id}} is not a {{label}}…" | a plain sentence | LO13, LO14 |
| `operations.payment-stays-with-payer` | restored onto the moved bill | refused | LO6, LO7 |
| `operations.date-years` | any year; some a server error | 1900 to 2199 | LO12 |
| `operations.restore-needs-supplier` | restored | refused | LO16 |
