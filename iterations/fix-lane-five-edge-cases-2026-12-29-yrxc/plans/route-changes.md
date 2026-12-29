# fix-lane-five-edge-cases-2026-12-29-yrxc — route changes

Iteration `fix-lane-five-edge-cases-2026-12-29-yrxc` · MODE initial (Baseline `none`, [LF1](decisions.md)) · Intake mode `brief` ·
Intake hash `dd8ce4b3d9cf` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Medicines | 0 | 6 | 0 |
| Medical sales | 0 | 3 | 0 |
| Purchases and suppliers | 0 | 3 | 0 |
| Prescriptions and kits | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — a stock level counts unexpired packs; a deleted maker is none; the sort `sellable_quantity` ([LF23](decisions.md)) | GET | `/api/v1/app/medicines` | medicine · read | list medicines | `BRIEF.md:8–9` | as planned |
| RC-2 | CHANGED — as RC-1 | GET | `/api/v1/app/medicines/exports` | medicine · export | export medicines | `BRIEF.md:8–9` | as planned |
| RC-3 | CHANGED — as RC-1 | GET | `/api/v1/app/medicines/{medicine_id}` | medicine · read | read a medicine | `BRIEF.md:8–9` | as planned |
| RC-4 | CHANGED — a kept batch keeps a deleted supplier | PATCH | `/api/v1/app/medicines/{medicine_id}` | medicine · update | change a medicine | `BRIEF.md:11` | as planned |
| RC-5 | CHANGED — no maker when it was deleted | POST | `/api/v1/app/medicines/{medicine_id}/restore` | medicine · delete | undo a delete | `BRIEF.md:8` | as planned |
| RC-6 | CHANGED — a remove clears leftover discounts too | POST | `/api/v1/app/medicines/near-expiry-discount` | medicine · update | set or remove the discount | `BRIEF.md:7` | as planned |
| RC-7 | CHANGED — the discount by batch | POST | `/api/v1/app/medical-sales` | medicine · create | sell | `BRIEF.md:7` | as planned |
| RC-8 | CHANGED — a deleted medicine comes back | DELETE | `/api/v1/app/medical-sales/{medical_sale_id}` | medicine · delete | void a sale | `BRIEF.md:10` | as planned |
| RC-9 | CHANGED — a deleted medicine comes back | POST | `/api/v1/app/medical-sales/{medical_sale_id}/returns` | payment · delete | return from patient | `BRIEF.md:10` | as planned |
| RC-10 | CHANGED — a deleted medicine comes back, its units counted | POST | `/api/v1/app/medical-purchase-orders/{medical_purchase_order_id}/receive` | medicine · update | receive goods | `BRIEF.md:10` | as planned |
| RC-11 | CHANGED — a deleted medicine comes back | DELETE | `/api/v1/app/suppliers/{supplier_id}/credits/{supplier_credit_id}` | medicine · delete | void a supplier credit | `BRIEF.md:10` | as planned |
| RC-12 | CHANGED — a kept line keeps a deleted medicine | PATCH | `/api/v1/app/medical-purchase-orders/{medical_purchase_order_id}` | medicine · update | change an order | [LF19](decisions.md) | as planned |
| RC-13 | CHANGED — as RC-12 | PATCH | `/api/v1/app/patients/{patient_id}/prescriptions/{patient_prescription_id}` | as today | change a draft | [LF19](decisions.md) | as planned |
| RC-14 | CHANGED — as RC-12 | PATCH | `/api/v1/app/prescription-kits/{prescription_kit_id}` | as today | change a kit | [LF19](decisions.md) | as planned |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 – RC-3 | medicine reads | behaviour | expired packs count as stock; a deleted maker is `{ name: '', tone: '' }` | only unexpired packs count; `null` | LF9, LF10 |
| RC-4 | medicine change | behaviour | a `400` for a supplier nobody changed | saved | LF14 |
| RC-5 | medicine restore | behaviour | a maker without a name | `manufacturer: null` | LF9 |
| RC-6 | bulk discount | behaviour | a remove skips medicines whose old packs are gone | it clears them | LF8 |
| RC-7 | new sale | behaviour | the medicine's discount on every pack | only on near-expiry packs | LF5, LF6 |
| RC-8 – RC-11 | stock coming back or in | behaviour | stock in a deleted medicine, seen nowhere | the medicine is back, or a `409` when its name was taken | LF11–LF13 |
