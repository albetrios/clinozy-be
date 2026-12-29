# fix-bill-save-and-contact-form-2026-12-29-fdxv — as built

Baseline: none · KICKOFF.md approved 2026-12-29

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 12: a kept line keeps the sessions it sold | As planned, plus: a change of a bill holds its patient offerings while it plans | a new quantity saved as a package is cut, and a line removed as its session is spent, wait for each other | the plan read the sessions before the other save wrote them, so the cut was lost (A-6) | [BF7](plans/decisions.md) | `3261f8e` | — |
| 3 | Bug 15: a preference may start with a number | As planned; the refusal's words stay | no new message key | "Use a lowercase key such as no_calls" is still true, in both server languages, and only this field uses it | [BF4](plans/decisions.md) | `bcaf189` | — |
| 2 | Bug 13: the sessions a unit was sold with; a package by its sale | As planned; the old rows also take the item's sessions when it has not changed since the sale | the item counts as unchanged only when it was not written since, or the audit log reaches back past the sale and names no change | the log keeps 90 days: without that check a single treatment sold before it, whose item later became a package, would turn into one (A-5) | [BF6, BF8–BF10](plans/decisions.md) | `606da1f` | — |
| 4 | Repair of the records bugs 12 and 13 left wrong | Bug 13 in row 2's migration, bug 12 in its own. Stricter than BF11: listed, not restored, when the bill's lines were changed after the item changed category, the item changed category twice, the log does not reach back to the sale, or the patient had it done or was made good since. Also listed: sessions a line got after its sale | more is listed, less is restored | the audit log holds field names, not values; each of these leaves two readings | [BF5, BF11](plans/decisions.md) | `863f872` | — |

## Revisions to upcoming rows

None.

## Summary

- Planned, not built (deferred — user OK): —
- Built, not planned: —
- Follow-ups for the next iteration: —

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
