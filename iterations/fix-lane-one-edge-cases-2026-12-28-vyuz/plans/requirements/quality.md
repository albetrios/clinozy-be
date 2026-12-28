# Quality requirements

| Identifier | Kind | Requirement | Source |
| --- | --- | --- | --- |
| `quality.no-server-error-on-input` | CHANGED | A wrong date in a request is the caller's error, never a server error | `BRIEF.md:14–15` |

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `quality.no-server-error-on-input` | `500` | `400` on the field | LO12 |
