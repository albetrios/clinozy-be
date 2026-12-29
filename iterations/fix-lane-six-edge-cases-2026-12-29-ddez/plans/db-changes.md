# fix-lane-six-edge-cases-2026-12-29-ddez — database changes

Iteration `fix-lane-six-edge-cases-2026-12-29-ddez` · MODE initial (Baseline `none`, [LS1](decisions.md)) · Intake mode `brief` ·
Intake hash `70cc70cb1635` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| # | Table | Column | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `app.appointments` | `slot_set_at` | — | when the booking last took its time: a booking, a move, a cancel brought back; not null, now by default | [LS9](decisions.md) |
| DB-2 | `app.appointments` | `status_before_check_in` | — | `scheduled` or `confirmed` while checked in, or null | [LS15](decisions.md) |
| DB-3 | `app.appointments` | `check_in_undone_at` | — | when a mistaken check-in was last undone, or null | [LS23](decisions.md) |

RLS: `app.appointments` is already FORCE RLS with its organization policy; nothing changes.

## Data repair

| Migration | Does |
| --- | --- |
| `appointments_slot_set_at_and_status_before_check_in` | DB-1, DB-2; an existing booking's `slot_set_at` is when it was made, or — moved before — its last change |
| `repair_moved_walk_ins` | bug 37: a walk-in that was moved becomes a planned booking, unless another booking holds its time ([LS19](decisions.md)) |

## Overview

```mermaid
erDiagram
  appointment["appointment · CHANGED · app.appointments"]
  task["task · EXISTING · app.tasks"]
  patient_review["patient_review · EXISTING · app.patient_reviews"]
  patient_check_in["patient_check_in · EXISTING · app.patient_check_ins"]
  appointment ||--o{ task : "is followed by"
  patient_review ||--o{ task : "asks a call-back"
  patient_check_in ||--o{ task : "asks a call-back"
```
