# fix-lane-one-edge-cases-2026-12-28-vyuz — database changes

Iteration `fix-lane-one-edge-cases-2026-12-28-vyuz` · MODE initial (Baseline `none`, [LO1](decisions.md)) · Intake mode `brief` ·
Intake hash `610379151a97` · 2026-12-28.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 1 | 0 |

| # | Table | Column | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `app.patient_offerings` | `validity_days` | — | `integer NULL`, 1–1095 — the days the package was sold with | [LO33](decisions.md) |

RLS: the table is already FORCE RLS with its organization policy; a new column changes nothing.

## Data repair

Two migrations ([LO30](decisions.md)), each between `NO FORCE` and `FORCE ROW LEVEL SECURITY` in one transaction:

| Migration | Repairs |
| --- | --- |
| `20261228133200_patient_offerings_validity_days.sql` | bug 3: a package lost with a price change, where the audit log shows it · bug 9: an end date left behind by its bill · fills DB-1 |
| `20261228133300_repair_undone_and_moved_money.sql` | bug 1: orphan undo entries, paid and refunded amounts · bug 10: another contact's payment, plan row and credit on a bill · bug 8: a credit's state · bug 62: a deleted supplier or vendor who is owed · bug 27: two-digit years · reports what needs a person |

## Overview

```mermaid
erDiagram
  invoice["invoice · EXISTING · app.invoices"]
  payment["payment · EXISTING · app.payments"]
  patient_offering["patient_offering · CHANGED · app.patient_offerings"]
  invoice ||--o{ payment : "is paid by"
  invoice ||--o{ patient_offering : "sells"
```
