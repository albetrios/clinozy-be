# Data

`data.invoice-series-per-gstin` — one invoice count per GST number and financial year; no GST number, the branch's own count; every old number kept. [db-changes.md › Stage 1, 2](../db-changes.md)

## Before → after

| Requirement | Before | After | Why |
| --- | --- | --- | --- |
| `data.invoice-series-per-gstin` | one count per branch and year | one count per GST number and year (a branch without one: its own) | VC3–VC7 |
