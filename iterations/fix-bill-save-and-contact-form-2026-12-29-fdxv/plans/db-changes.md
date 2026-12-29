# fix-bill-save-and-contact-form-2026-12-29-fdxv — database changes

Iteration `fix-bill-save-and-contact-form-2026-12-29-fdxv` · MODE initial (Baseline `none`, [BF1](decisions.md)) · Intake mode `brief` ·
Intake hash `d961f60ec272` · 2026-12-29.

| NEW | CHANGED | REMOVED |
| --- | --- | --- |
| 0 | 2 | 0 |

| # | Table | Column | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| DB-1 | `app.patient_offerings` | `sessions_per_unit` | — | the sessions one unit of its bill line was sold with; null = not known, for an old row its records do not prove | [BF8](decisions.md) |
| DB-2 | `app.contacts` | `preference_tags` | each starts with a letter | each starts with a letter or a number | [BF4](decisions.md) |

Both tables keep their organization rules. No table is new.

## Data repair

| Repairs | Proof |
| --- | --- |
| bug 13: a package cut to 1 | its bill line's quantity, the audit log's sessions edit, or the item's sessions unchanged since the sale |
| bug 12: an erased package | [BF11](decisions.md); the rest is listed for a person |

## Overview

```mermaid
erDiagram
  invoice_item["invoice_item · EXISTING · app.invoice_items"]
  patient_offering["patient_offering · CHANGED · app.patient_offerings"]
  contact["contact · CHANGED · app.contacts"]
  invoice_item ||--o| patient_offering : "sells"
```

## Stage 1 — patient_offering

**Holds** what a patient bought. **Table** `app.patient_offerings`. **Sources** `BRIEF.md:8`, `:9`. **Open** none.

```mermaid
erDiagram
  patient_offering["patient_offering · CHANGED · app.patient_offerings"] {
    id id PK
    id invoice_item_id FK
    number sessions_total
    number sessions_used
    number sessions_per_unit "ADDED"
  }
```

## Stage 2 — contact

**Holds** a person. **Table** `app.contacts`. **Sources** `BRIEF.md:11`. **Open** none.

```mermaid
erDiagram
  contact["contact · CHANGED · app.contacts"] {
    id id PK
    text preference_tags "CHANGED: a number may come first"
  }
```
