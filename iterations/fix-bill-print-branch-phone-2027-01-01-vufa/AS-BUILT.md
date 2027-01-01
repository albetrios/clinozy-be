# fix-bill-print-branch-phone-2027-01-01-vufa — as built

Baseline: none · KICKOFF.md lite go 2027-01-01 (the owner's standing go, BP1)

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `branch_phone` on every invoice | `InvoiceOutput.branch_phone` (`string \| null`); the serializer leaves it null and the invoice rules' `decorate` fills it through `attachBranchPhones` — one call of the new `branchPhones` rule port (`BaseRecordPorts`, wired in `app.container.ts`) to `BranchesService.findPhones` → `BranchesRepository.findPhonesByPublicIds` (one `SELECT public_id, phone` for every branch the page names, open or closed); the list and detail route descriptions, the OpenAPI record `invoicesRecordSchema` and its example, the captured examples of the five invoice routes, the invoices and branches overviews; tests `invoice-branch-phone.integration.test.ts` (4) and `invoices.branch-phone.unit.test.ts` (1), each failing before | the port takes the resolved `organizationId`, so a page costs one query (no organization lookup) | one read per page (BP4) | BP2 – BP7 | `dddb51e7` | 2027-01-01 · Claude under the owner's standing go |
| 2 | The Close gates, the frontend map, the test report | `pnpm ci:local --selected` — all 36 steps, the selected tests 478 files / 5,385 tests (481 of 1,381 files selected); `pnpm test:rls-role:changed` as `clinozy_be_app` — 82 files / 1,022 tests (the selection is not everything); `pnpm sonar:scan` — 0 issues, 0 hotspots; `plans/frontend-route-map.md` (456 routes); `plans/test-report.md` | `/be-pre-merge-review` not run in this session | the owner reviews the PR they raise; the change is one field read through one port | — | (the Close commit) | 2027-01-01 · Claude under the owner's standing go |

## Revisions to upcoming rows

None.

## Summary

- Planned, not built: none.
- Built, not planned: none — the port's `organizationId` argument keeps the page at one query (row 1).
- Follow-ups: the website drops its separate branch read for a bill's print (clinozy-fe, same bug); `branches.phone` is `NOT NULL`,
  so `branch_phone` is null today only when no phone is read (BP5).

## Standing deviations

None.
