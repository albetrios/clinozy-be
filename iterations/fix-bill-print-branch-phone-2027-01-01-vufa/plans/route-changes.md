# fix-bill-print-branch-phone-2027-01-01-vufa — route changes

Iteration `fix-bill-print-branch-phone-2027-01-01-vufa` · MODE initial (Baseline `none`, [BP1](decisions.md)) · no drop · 2027-01-01.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Invoices | 0 | 6 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — each invoice returns `branch_phone` | GET | `/api/v1/app/invoices` | payment · read | list bills | BP2 | `dddb51e7` |
| RC-2 | CHANGED — as RC-1 | GET | `/api/v1/app/invoices/{invoice_id}` | payment · read | read a bill (the print) | BP2 | `dddb51e7` |
| RC-3 | CHANGED — as RC-1 | POST | `/api/v1/app/invoices` | payment · create | make a bill | BP2 | `dddb51e7` |
| RC-4 | CHANGED — as RC-1 | PATCH | `/api/v1/app/invoices/{invoice_id}` | payment · update | change a bill | BP2 | `dddb51e7` |
| RC-5 | CHANGED — as RC-1 | POST | `/api/v1/app/invoices/{invoice_id}/restore` | payment · delete | restore a bill | BP2 | `dddb51e7` |
| RC-6 | CHANGED — the CSV gains a `branch_phone` column | GET | `/api/v1/app/invoices/exports` | payment · export | download bills | BP6 | `dddb51e7` |

Not changed (BP6): the two previews (no invoice), `DELETE /api/v1/app/invoices/{invoice_id}` (204), the medical sales
(`MedicalSaleOutput`; a sale's bill prints through RC-2), payments, pending credits and credit notes.

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 – RC-5 | bills | output | `branch_id` and `gst_number` only; the print read the branch's phone through `GET /app/branches/{branch_id}/contact` | also `branch_phone` (`string \| null`, E.164): the bill's own branch's phone today, read live — a closed branch and one the reader does not work at included; null only when no phone is read | BP2, BP3, BP5 |
| RC-6 | bills' CSV | output | no phone column | a `branch_phone` column | BP6 |
