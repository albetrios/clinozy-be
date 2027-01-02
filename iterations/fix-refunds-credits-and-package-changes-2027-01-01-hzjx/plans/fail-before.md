# Fail-before — clinozy-be PR #314 (iteration 22)

Old code = `67c79c2` (main before the PR) with ONLY the PR's test files and test helpers checked out from `73ab794`
(the 11 proof-test files + `app-records.factory.ts`, `app-repair.factory.ts`, `src/tests/helpers/app-route-requests.ts`; no product code).
Command: `TEST_DATABASE_NAME_SUFFIX=fb pnpm exec vitest run --project integration --project e2e --project unit-db --project unit [--project property] <files>`.
Result on 67c79c2: 10 of 11 files failed, 81 tests failed / 42 passed; the property file failed the run (unhandled error, exit 1).
Head: `73ab794` is `73ab794` = `e17794b` + 2 unpushed bug-207 commits, so CI does not cover it.
The same 11 files were run the same 11 files on `73ab794` locally: **11 files, 137 tests passed, exit 0**. (e17794b's CI: matrix Integration / Unit / Contract+property all success; Quality gate and Iteration freeze failed.)

| Bug | Proof test (file › name) | On 67c79c2 (old code) | On 73ab794 |
| --- | --- | --- | --- |
| 130 | `patient-packages.integration` › "bug 130: a sold package keeps its bill line's name and sessions after the price list changes" | failed: the list: expected 'Hair pack of 6 …' to be 'Hair pack of 4 …' | passed (local run) |
| 130 | `patient-packages.integration` › "bug 130: an invoiced plan row reads its bill line's name; one not yet billed, today's" | failed: expected 'Plan pack of 6 …' to be 'Plan pack of 4 …' | passed |
| 130 | `patient-packages.integration` › "bug 130: a package written before the change reads its line's name, no migration" | failed: expected 'Legacy pack renamed …' to be 'Legacy pack …' | passed |
| 145 | `package-refund-sessions.integration` › "A-1: a full credit note cancels all 4 — nothing left, a session refused, the money unchanged" | failed: expected '4/0/4/null/active' to be '4/0/4/0/active' | passed |
| 145 | `package-refund-sessions.integration` › "1 of 4 used keeps that one; more than what is left is a 409 (a stale screen)" | failed: POST credit-notes → 400 invalid_field (the old API doesn't take the field) | passed |
| 145 | `package-refund-sessions.integration` › "undo: delete and restore the refund, reverse it on a closed day, delete the reversal" | failed: "give it all back" POST credit-notes → 400 invalid_field | passed |
| 147 | `app-credit-names-a-bill.integration` › "A gives its money back, B is paid, the file is paid once, A is not given back twice" | failed: A: money given back: expected '1000,0,0' to be '0,1000,0' | passed |
| 147 | `payments.ledger.unit` › "a credit used on another bill moves its own bill's money from paid to refunded" (+ "a reversal of that receipt moves it back…") | import fails: `creditNoteInvoiceEffect` (is not a function) | passed |
| 147 | `app-credit-names-a-bill.integration` › "part: ₹400 used leaves ₹600…"; "undo: delete, restore, and reverse on a closed day move both bills" | failed: expected '1000,0,0' to be '600,400,0' / '0,1000,0' | passed |
| 150 | `app-credit-names-a-bill.integration` › "got it back pays the bill: a receipt on it, the credit got back" | failed: the bill is paid: expected '800,0,200' to be '1000,0,0' | passed |
| 150 | same › "part: ₹100 leaves ₹100 due and ₹100 open"; "the bill paid meanwhile…: 409 invoice_paid"; "more than the due: 409 more_than_due" | failed: '800,0,200' vs '900,0,100'; stale settle → 200 (want 409 invoice_paid); over-due settle → 200 (want 409 more_than_due) | passed |
| 151 | `app-advance-on-bill.integration` › "A-5: the advance shows, is used on the bill in one step, the due drops, the cash does not move" | failed: the advance left: expected 'null' to be '5000' | passed |
| 153 | `app-reversal-and-supplier-credits.integration` › "delete: ₹700 due, the credit adjusted; Undo brings the payment back" | failed: the credit is used at once: expected '0,0,1000' to be '0,300,700' | passed |
| 153 | same › "a smaller edit, then raising it back"; "a reversal on a closed day, and deleting it" | failed: '500,0,500' vs '500,300,200'; '0,0,1000' vs '0,300,700' | passed |
| 155 | `app-reversal-and-supplier-credits.integration` › "reverse, delete the reversal, reverse again: one live reversal, the cash right" | failed: reverse again → 409 already_reversed (want 200); one live reversal: 0 not 1 | passed |
| 155 | same › "two Reverse at once: exactly one reversal" | failed: got ['409 already_reversed', …] not ['200', '409 already_reversed'] | passed |
| 148 | `medical-return-undo.integration` › "the refund alone can't be deleted or reversed; its mode still changes" | failed: DELETE the refund → 204 (want 409) | passed |
| 148 | same › "undo return: stock back, the sale paid, returnable again; twice is a 409" | failed: POST …/returns/:id/undo → 404 Route not found | passed |
| 185 | `invoice-final-amount.integration` › "a typed Final of ₹4,000 is a ₹4,000.00 bill; ₹4,000 paid makes it fully paid (A-10)" | failed: POST /app/invoices → 400 invalid_field (no final amount field) | passed |
| 185 | `invoice-final-amount.integration` › "₹12,500 and ₹13,000 on ₹12,000 + 18% stay exact; the preview agrees" | failed: POST /app/invoices/preview → 400 invalid_field | passed |
| 185 | `invoices.amounts.unit` › "₹3,500 + 18% typed as ₹4,000 comes to ₹4,000.00, not ₹3,999.91" | failed: expected 4130 to be 4000 | passed |
| 185 | `invoices.amounts.property.unit` › "for every GST slab, either side of the price" | **reported ✓ but the run fails**: unhandled `TypeError: fullLineAmountOf is not a function` (missing product symbol) → exit 1. Effectively import fails: `fullLineAmountOf`; the test's own ✓ is not a real pass | passed (no error) |
| 207 | `medical-sale-margin.integration` › "the batch bought again at another rate…", "the medicine's units per pack changed…", "the batch's rate edited by hand…" | file fails to load: ENOENT `migrations/20270101171741_invoice_items_cost_snapshot_fill.sql` (the PR's migration; the margin assertions themselves never ran on old code) | passed |

Notes: no cited proof test genuinely passed on old code. Two caveats: bug 185's property test shows ✓ on old code only because the missing function threw outside the awaited assertion (the run still exits 1), and bug 207's file fails at load on a missing product migration, so its assertions were not exercised against old code.
