# Operation requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `operations.renew-repeat` | CHANGED | A repeated renewal within the window answers with the session's current cookie | `BRIEF.md:7` |
| `operations.replay-ends-sessions` | EXISTING | A key retired longer ago ends every session of the person; a made-up one ends none | `BRIEF.md:31–32` |
| `operations.sign-in-reasons` | CHANGED | A wrong email code and a missing or refused safety check carry a machine reason | `BRIEF.md:15` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `operations.renew-repeat` | the third repeat ends every session | the same cookie again | LN7, LN18 |
| `operations.sign-in-reasons` | words only | words and a `reason` | LN13 |
