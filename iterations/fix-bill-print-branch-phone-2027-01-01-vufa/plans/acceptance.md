# fix-bill-print-branch-phone-2027-01-01-vufa — acceptance

The server's half; the website's print is in clinozy-fe.

| Item | Source | Result | Evidence |
| --- | --- | --- | --- |
| A-1 A bill at branch B read by a member who works at branch A (with `branch:read`) carries B's phone, list and detail | BP2 | pass | `src/domains/app/sub-domains/billing/__tests__/integration/invoice-branch-phone.integration.test.ts` — fails before the change, passes after |
| A-2 The same after branch B is closed | BP2 | pass | same test |
| A-3 Every route that returns an invoice carries it: create, change, restore, list, detail; the export has the column | BP6 | pass | same test |
| A-4 One read of the branches per page, whatever the number of bills and branches (no N+1) | BP4 | pass | same test — a spy on `BranchesService.findPhones` counts one call naming both branches |
| A-5 Null when no phone is read for the bill's branch | BP5 | pass | `src/domains/app/sub-domains/billing/invoices/__tests__/unit/invoices.branch-phone.unit.test.ts` |
| A-6 Nothing else of the branch leaks; OpenAPI shows `branch_phone` on the invoice record | BP7 | pass | the OpenAPI record schema `invoicesRecordSchema`; the test checks the keys of the answer |
| A-7 The Close gates green | be-kickoff-iteration › Close | pass | `pnpm ci:local --selected` 36 steps, 478 files / 5,385 tests; `pnpm test:rls-role:changed` 82 files / 1,022 tests; `pnpm sonar:scan` 0 issues / 0 hotspots; `plans/test-report.md` |
