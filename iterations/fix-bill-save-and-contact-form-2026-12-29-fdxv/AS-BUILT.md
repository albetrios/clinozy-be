# fix-bill-save-and-contact-form-2026-12-29-fdxv — as built

Baseline: none · KICKOFF.md approved 2026-12-29

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 12: a kept line keeps the sessions it sold | As planned, plus: a change of a bill holds its patient offerings while it plans | a new quantity saved as a package is cut, and a line removed as its session is spent, wait for each other | the plan read the sessions before the other save wrote them, so the cut was lost (A-6) | [BF7](plans/decisions.md) | `3261f8e` | 2026-12-29 · a separate reviewer, three rounds · `68c87a8` |
| 3 | Bug 15: a preference may start with a number | As planned; the refusal's words stay | no new message key | "Use a lowercase key such as no_calls" is still true, in both server languages, and only this field uses it | [BF4](plans/decisions.md) | `bcaf189` | 2026-12-29 · a separate reviewer, three rounds · `68c87a8` |
| 2 | Bug 13: the sessions a unit was sold with; a package by its sale | As planned; which old rows count as packages is stricter: only where nothing else explains the record | a sessions change alone proves nothing: it must be the only one, by a member, with no change of the bill’s lines after it; an item unchanged since the sale decides with its own sessions; the audit outbox is read too | the first fill made packages of single treatments whose line was swapped, corrected, or raised and set back (the review) | [BF6, BF8–BF10, BF14, BF15](plans/decisions.md) | `606da1f`, `1c202ba` | 2026-12-29 · a separate reviewer, three rounds · `68c87a8` |
| 4 | Repair of the records bugs 12 and 13 left wrong | Bug 13 in row 2’s migration, bug 12 in its own. Stricter than BF11: also listed, not restored, when the bill’s lines were changed after the item changed category, the item changed category twice or outside the log, no other purchase shows it sold sessions before, or the patient was made good since. Also listed: sessions a line got after its sale | more is listed, less is restored | the audit log holds field names, not values; each of these leaves two readings (the review restored a package on a line sold as a product) | [BF5, BF11, BF14, BF16](plans/decisions.md) | `863f872`, `1c202ba` | 2026-12-29 · a separate reviewer, three rounds · `68c87a8` |
| 5 | Acceptance on the running app, a separate review, gates | Every bug's steps and limits repeated on the running app; three review rounds; the Close gates | — | — | [BF13](plans/decisions.md) | the close commit | 2026-12-29 · a separate reviewer, three rounds · `68c87a8` |

## Revisions to upcoming rows

- Row 5 also proves A-14 and A-15, two points the user added on 2026-12-29 after rows 1–4:
  - a changed quantity moves the sessions one unit was sold with ([BF17](plans/decisions.md), `7998cfc`);
  - a bill is not deleted while a session of its package is spent ([BF18](plans/decisions.md), `f6a22de`).
- A unit is not taken away when fewer sessions are left than it was sold with ([BF21](plans/decisions.md), `25207a4`); two limits of old rows are accepted ([BF22, BF23](plans/decisions.md)).
- After the second review and the merge of `main` (`c272496`): an old unit whose sold sessions are not proven is null, not a cautious number ([BF19](plans/decisions.md), `1f77f49`); the restore lists what may have been replaced and names what it restored ([BF20](plans/decisions.md), `5fb66c3`).

- After the pre-merge reviews: the guard against the previous release ([BF24](plans/decisions.md)), ids only in the public deploy log ([BF25](plans/decisions.md)), the migrations' names and lock order ([BF26](plans/decisions.md)). `KICKOFF.md` §10 says two migrations and A-13; it is three, and A-15.

## Summary

- Planned, not built (deferred — user OK): —
- Built, not planned: a changed quantity moves the sessions a unit was sold with, a unit is refused when its sessions are gone, a bill delete waits for a treatment (BF17, BF18, BF21)
- Follow-ups for the next iteration: two older faults, each its own task — a bill’s lines sent in another order answer a server error; a treatment recorded as its patient file is deleted can answer one (it rolls back, nothing is lost)

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
