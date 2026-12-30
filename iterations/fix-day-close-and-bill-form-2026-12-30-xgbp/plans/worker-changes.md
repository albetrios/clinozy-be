# fix-day-close-and-bill-form-2026-12-30-xgbp — background work

Iteration `fix-day-close-and-bill-form-2026-12-30-xgbp` · MODE initial (Baseline `none`, [DC1](decisions.md)) · Intake mode `brief` ·
Intake hash `48b4a270e1bd` · 2026-12-30.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| # | Change | Background work | When it runs | What it touches | On failure | Who is told | Requirement | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| WC-1 | CHANGED | close past days nobody closed | hourly, as today | Day close and its events | retried; never closes a day twice | nobody | `background.day-close-auto-close` | `BRIEF.md` › 77, 81, 82 | queue `day-close-auto-close` (its job and sweep) · `95a9227f`, `08749727` |

## Before → after

| # | Background work | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| WC-1 | close past days nobody closed | which days, what it keeps, what follows | every open day two days old, a day reopened a minute ago too; the event's figures only in English text; the next day's carried opening left as it was | a day reopened in the last 24 hours waits; the event keeps counted, expected and reason; the next open day's carried opening takes the count | DC5, DC6, DC7 |
