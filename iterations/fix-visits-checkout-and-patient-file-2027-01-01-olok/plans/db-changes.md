# fix-visits-checkout-and-patient-file-2027-01-01-olok — database changes

Iteration `fix-visits-checkout-and-patient-file-2027-01-01-olok` · MODE initial (Baseline `none`, [VC1](decisions.md)) · Intake mode `brief` ·
Intake hash `ee7d02572f4c` · 2027-01-01.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 2 | 0 |

## Stage 1 — invoice

**Holds** a bill (clinic and pharmacy). **Table** `app.invoices`. **Added** one text field, the series the bill was numbered in
— the branch's GST number when it has one, else the branch itself — written once when the bill is numbered ([VC5](decisions.md)).
**Changed** the unique rule on the number: per series and financial year, for bills that carry a series; the per-branch rule goes
([VC6](decisions.md)). **Old records** keep an empty series and their numbers; none is rewritten ([VC4](decisions.md)).
**Sources** `BRIEF.md:8`. **Open** none. RLS unchanged.

```mermaid
erDiagram
  invoice["invoice · CHANGED · app.invoices"] {
    id id PK
    id branch_id FK
    text invoice_number
    text financial_year
    text invoice_series "ADDED"
  }
```

## Stage 2 — record counter

**Holds** the running counts behind record numbers. **Table** `app.record_counters`. **Changed** what an invoice count is
keyed on: one count per GST number and financial year; a branch without a GST number keeps its own count ([VC3](decisions.md)).
**Old records** the branch counts stay; each GST number's count starts after the highest count of the branches holding it
([VC4](decisions.md), [VC7](decisions.md)). **Sources** `BRIEF.md:8`. **Open** none. FORCE RLS unchanged.

```mermaid
erDiagram
  record_counter["record_counter · CHANGED · app.record_counters"] {
    id organization_id FK
    text counter_key "CHANGED: an invoice count per GST number and year"
    number last_value
  }
```

## Overview

```mermaid
erDiagram
  branch["branch · EXISTING · app.branches"]
  invoice["invoice · CHANGED · app.invoices"]
  record_counter["record_counter · CHANGED · app.record_counters"]
  branch ||--o{ invoice : "bills"
```
