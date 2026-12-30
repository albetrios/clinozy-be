# fix-stock-checks-and-typed-numbers-2026-12-30-tmic — as built

Baseline: none · KICKOFF.md approved 2026-12-30

Each card's steps were run on the running app before any change. Ten bugs were seen; bug 53 was mostly fixed by clinozy-fe #326
(`1,000` is 1000), and its last point, an unclear figure that is said, was still open.

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bugs 51 and 60: a count checked against the figure seen; a deleted item named (RC-1 – RC-3) | A count is checked against the item's `quantity_version`, which the database counts up with every movement; refused with `stock_changed`, naming the items; a deleted item named; an item and its count saved in one change | a counter in place of the figure, one column and a trigger; a bill's lines received in item order; a count alone leaves `updated_at` | the reviews: a use and a receipt that cancel out; the previous release during a deploy; a rare deadlock | [SN4 – SN7, SN9, SN13, SN14, SN17](plans/decisions.md) | `a2d3ab5`, `f109e5f`, `b8ce6a9`, `7aff6d2` | 2026-12-30 · review agents · standing answer |
| 2 | Bug 54: a purchase's names (RC-4) | `stock_vendor_name` and `items[].stock_item_name` on every purchase answer and the export, read from the deleted rows too | — | — | [SN8](plans/decisions.md) | `a2d3ab5` | 2026-12-30 · review agents · standing answer |
| 3 | Bugs 56, 58 and 61: searches as typed (RC-5 – RC-7) | One reading of a typed search (`typed-search.util.ts`) for contacts, leads, patients, appointments, suppliers and MRs | also invoices, payments, pending credits and medicine sales; pasted direction marks and dashes; record numbers in any digits | the same fault elsewhere; the reviews | [SN15, SN16, SN18](plans/decisions.md) | `d8469d9`, `f109e5f`, `b8ce6a9` | 2026-12-30 · review agents · standing answer |
| 4 | The cards' steps on the running app; reviews and gates | All eleven replayed, and the limits that need two people | — | — | — | — | 2026-12-30 · review agents · standing answer |

## Revisions to upcoming rows

None.

## Limit list — proof

| Bug | Situation | Test |
| --- | --- | --- |
| 51 | two people at once: two checks, a check and a change, a check and a delete, a check and a purchase; double click; the lost answer sent again, and a new request; a use while counting; an old tab; an item's field and count together; a use and a receipt that cancel out; a writer that knows nothing of the counter | `stock-counts-as-seen.integration.test.ts` |
| 51 | Save pressed again and again after a refusal; a chip tapped after it | clinozy-fe `StockMovementDrawer.test.tsx`, `StockItemDrawer.test.tsx`; live with double click, six quick clicks and held keys |
| 52, 53 | none | — |
| 54 | bills saved before; a renamed vendor | `stock-counts-as-seen.integration.test.ts` › names; live: a vendor deleted while the bill is open |
| 55 | tapped twice; 50 rows; a quantity typed before its item | clinozy-fe `stock-purchase-form.test.ts` |
| 56, 58, 61 | people saved before; a handle without `@`; pasted marks and dashes; mixed digits | `contacts`, `medical`, `billing-desk`, `patients` integration tests; `typed-search.util.unit.test.ts` (random searches against the old reading: none lost) |
| 57 | no internet at the minute's read; a use after typing; the page asleep | clinozy-fe `StockCheckDrawer.test.tsx`; live: a colleague's use shown after 58 s |
| 59, 61 | the language changed while a box is open; mixed digits; typing in the middle of a figure | clinozy-fe `drawer-number-controls.locale.test.tsx`, `items-field-cells.locale.test.tsx` |
| 60 | several items deleted; deleted between the read and the save | `stock-counts-as-seen.integration.test.ts`; clinozy-fe `StockCheckDrawer.test.tsx` |

## Review

Two reviewers who built nothing, each twice, then the four of `/be-pre-merge-review`. Server: no critical or major; the minors all
fixed, each fault with a test: tenant isolation clean; a range check on the counter; a count on an item's change always comes with its
version and is answered from its own transaction; a renamed vendor tested; these records corrected.
Website: two majors in the count's refusal (a second press, then a chip, counted as an answer) and nine smaller points, all fixed with tests.

## Summary

- Planned, not built: none.
- Built, not planned: SN13 – SN15, SN17, SN18.
- Follow-ups for the next iteration: a name and a mobile together in the money and sales lists (SN16).

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |

## Gates

On `7aff6d2`, 2026-12-30: `pnpm ci:local --selected` green (13,031 tests passed, 1 skipped), `pnpm test:rls-role:changed` green
(920 passed), SonarQube one minor finding, fixed after. Then `main` (#299) was merged in, so no green stamp covers the closing tree in
`plans/test-report.md`; the push and the pull request's checks test that tree.
