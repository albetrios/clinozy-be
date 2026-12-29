# fix-lane-six-edge-cases-2026-12-29-ddez — background work

Iteration `fix-lane-six-edge-cases-2026-12-29-ddez` · MODE initial (Baseline `none`, [LS1](decisions.md)) · Intake mode `brief` ·
Intake hash `70cc70cb1635` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| # | Change | Job | What | Source | Built |
| --- | --- | --- | --- | --- | --- |
| WK-1 | CHANGED | the task rules of an organization | `call_back` closes when its record is gone or no longer low; `confirm`, `arrive`, `rebook` count from the visit's time, `aftercare` and `medical_rep_visit` from their due moment; a correction or delete of a review or check-in asks for a run at once | `BRIEF.md:8, 13` | 2026-12-29 |

## Before → after

| # | Before | After | Why |
| --- | --- | --- | --- |
| WK-1 | a call-back closes only by a logged action; any change to the record opens a finished task again | it follows its record; a finished task waits for a new time or day | LS7–LS11 |
