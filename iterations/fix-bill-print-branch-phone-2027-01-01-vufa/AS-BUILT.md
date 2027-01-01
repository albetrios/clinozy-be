# fix-bill-print-branch-phone-2027-01-01-vufa — as built

Baseline: none · KICKOFF.md lite go 2027-01-01 (the owner's standing go, BP1)

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `branch_phone` on every invoice | `InvoiceOutput.branch_phone` (`string \| null`); the serializer leaves it null and the invoice rules' `decorate` fills it through `attachBranchPhones` — one call of the new `branchPhones` rule port (`BaseRecordPorts`, wired in `app.container.ts`) to `BranchesService.findPhones` → `BranchesRepository.findPhonesByPublicIds` (one `SELECT public_id, phone` for every branch the page names, open or closed); the list and detail route descriptions, the OpenAPI record `invoicesRecordSchema` and its example, the captured examples of the five invoice routes, the invoices and branches overviews; tests `invoice-branch-phone.integration.test.ts` (4) and `invoices.branch-phone.unit.test.ts` (1), each failing before | the port takes the resolved `organizationId`, so a page costs one query (no organization lookup) | one read per page (BP4) | BP2 – BP7 | (this commit) | 2027-01-01 · Claude under the owner's standing go |
