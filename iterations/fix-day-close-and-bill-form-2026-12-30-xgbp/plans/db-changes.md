# fix-day-close-and-bill-form-2026-12-30-xgbp — database changes

Iteration `fix-day-close-and-bill-form-2026-12-30-xgbp` · MODE initial (Baseline `none`, [DC1](decisions.md)) · Intake mode `brief` ·
Intake hash `48b4a270e1bd` · 2026-12-30.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 2 | 0 |

## Overview

```mermaid
erDiagram
  day_close["day_close · EXISTING · app.day_closes"]
  day_close_event["day_close_event · CHANGED · app.day_close_events"]
  branch["branch · EXISTING · app.branches"]
  invoice["invoice · CHANGED · app.invoices"]
  day_close ||--o{ day_close_event : "records"
  branch ||--o{ day_close : "has"
  branch ||--o{ invoice : "bills"
```

## Stage 1 — day-close events

**Holds:** what happened to a day, now with the figures each step acted on. **Table:** `app.day_close_events`. **Sources:** `BRIEF.md` › 77, 81.
**Added:** the figures ([DC6](decisions.md)), the kind `carried` ([DC7](decisions.md)); after the pre-merge review, checks that a count and an opening are never below zero and that each kind keeps only its own figures, and a temporary previous-release trigger on `app.day_closes` that carries that release's closes ([DC20](decisions.md)). **Open:** none.

```mermaid
erDiagram
  day_close_event["day_close_event · CHANGED · app.day_close_events"] {
    id id PK
    id day_close_id FK
    choice kind "CHANGED: adds carried"
    money counted_cash "ADDED"
    money expected_cash "ADDED"
    text difference_reason "ADDED"
    money opening_cash "ADDED"
  }
```

## Stage 2 — invoices

**Holds:** a bill, now with the GSTIN it was made with. **Table:** `app.invoices`. **Sources:** `BRIEF.md` › 76.
**Added:** `gst_number` ([DC10](decisions.md)); existing rows filled once from their branch. **Open:** none.

```mermaid
erDiagram
  invoice["invoice · CHANGED · app.invoices"] {
    id id PK
    id branch_id FK
    text gst_number "ADDED"
  }
```
