# Realtime

- `realtime.visit-reads-again` — the visit page reads treatments and bills on open, each minute, and before "nothing to bill" (website).
- `realtime.activity-after-money` — the Activity column reads again after money saves (website).

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `realtime.visit-reads-again` | cached 5 minutes | on open, each minute, before deciding | VC13 |
| `realtime.activity-after-money` | after reload only | at once | VC16 |
