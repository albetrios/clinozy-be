# fix-lane-one-edge-cases-2026-12-28-vyuz — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-28 for this run: take every decision yourself (the recommended option), record it
here, never ask. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **LO1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-28 | the user (full iteration) | RED |
| **LO2** — Branch | `claude/*` · `fix/lane-one-edge-cases` | **`fix/lane-one-edge-cases`** in both repositories, from the latest `main` | 2026-12-28 | the user | RED |
| **LO3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in before every push; then the pull request, and a squash merge once every check is green | 2026-12-28 | the user | RED |
| **LO4** — Bug 1: what an undone payment refuses | every change and the delete · only money changes | **Every change and the delete**, a `409 already_reversed` (the reason the undo action already answers) while a live undo entry exists; delete the undo entry first | 2026-12-28 | standing answer | RED |
| **LO5** — Bug 1: bringing an undo entry back | always · only onto the payment it undid | **Only when its payment is live with the same amount and links** — otherwise the two no longer cancel out; a `409 record_restore_conflict` | 2026-12-28 | standing answer | AMBER |
| **LO6** — Bug 10: the restored receipt | move it to the new patient · refuse | **Refuse**, a `409 record_restore_conflict`, when the bill is gone or is another contact's; the same check guards the delete of an undo entry, which would put the money back too | 2026-12-28 | standing answer | RED |
| **LO7** — Bug 10: the plan row of a moved bill | keep · release | **Release:** the line is linked as a new line is — the new patient's own open plan row, else none. A released row goes from accepted to planned only when nothing else invoices it | 2026-12-28 | standing answer | AMBER |
| **LO8** — Bug 2: sessions when the quantity changes | rebuild per unit · add or take the difference | **The same quantity keeps the stored number; another quantity adds or takes the changed units' sessions** (stored ÷ quantity, rounded, at least 1), never under 1 — sessions taken off stay off | 2026-12-28 | standing answer | AMBER |
| **LO9** — Bug 3: which lines keep a deleted service | none · the kept line that already has it | **The kept line that already has it.** It also keeps its package and its lowest price; a new line, or a line changed to a deleted service, is refused as today | 2026-12-28 | standing answer | RED |
| **LO10** — Bug 9: how a hand-set end date is known | a new column · compare with the rule | **Compare:** an end date equal to old bill date + the service's validity days was never set by hand, and moves; any other stays. No stored data changes | 2026-12-28 | standing answer | AMBER |
| **LO11** — Bug 9: a line changed to another package | keep the end date · the new package's | **The new package's** (bill date + its validity days, or none) | 2026-12-28 | standing answer | RED |
| **LO12** — Bugs 11, 27: the years a date takes | 0001–9999 · a sensible range | **1900 to 2199**, in the one shared date, instant and month check, so every form and filter of the app has it; a `400` on the field | 2026-12-28 | standing answer | AMBER |
| **LO13** — Bug 6: where the words are filled in | each caller · the error handler | **The error handler:** a field message with the main message's key takes its words — it covers every caller, today's and later ones | 2026-12-28 | standing answer | RED |
| **LO14** — Bug 6: the text | keep the id · plain words | **Plain words:** "This patient was not found — it may have been deleted. Pick another one."; the field still names what to fix | 2026-12-28 | standing answer | AMBER |
| **LO15** — Bug 8: the credit's state | from the deleted entry · from the payment it undid | **From the payment it undid** | 2026-12-28 | standing answer | RED |
| **LO16** — Bug 62: undo with a deleted supplier or vendor | bring the supplier back too · refuse | **Refuse**, a `409 record_restore_conflict` naming the supplier or vendor — opt-in per reference, since a past record may keep a deleted service | 2026-12-28 | standing answer | RED |
| **LO17** — Rows in parallel | worktree lanes · one checkout | **One checkout:** rows 1, 2, 4 share the billing files and rows 3, 5 are a few lines each; the website row and the reviews run beside them | 2026-12-28 | Claude | AMBER |
| **LO18** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed; only refusals and texts change | 2026-12-28 | standing answer | RED |
| **LO19** — Approval | approve · send back | **Approved** | 2026-12-28 | standing answer | RED |
| **LO20** — Bug 27: a month's last year | 2199 as for a date · none | **None:** a month takes 1900 on. The GST summary already refuses a month to come on `month`, and a far expiry is a batch that never expires; only the first year crashed | 2026-12-28 | Claude (`medical-purchase-gst` suite) | SCOPE |
| **LO21** — Review: a refunded bill's contact | may change once nothing is left paid · fixed once money came in | **Fixed once money came in**, refunded or not (the existing `400 contact_id`): deleting or reversing the refund would otherwise pay another contact's bill | 2026-12-28 | Claude (reviews) | SCOPE |
| **LO22** — Review: a typed party's refund | refused on restore · its bill only has to be live | **Its bill only has to be live** — it names no contact to compare | 2026-12-28 | Claude (reviews) | SCOPE |
| **LO23** — Review: settling a credit whose bill moved to another contact | against that bill · a plain refund | **A plain refund** — another contact's money is never taken off their bill | 2026-12-28 | Claude (reviews) | SCOPE |
| **LO24** — Review: an unchanged session count | written again · left alone | **Left alone**, so a count staff lower at the same moment stays | 2026-12-28 | Claude (reviews) | SCOPE |
| **LO25** — Review: which messages drop the id | every one · where one record is picked, or a line can be named | **A bill's, an order's, a sale's and a prescription's line says which line and to pick another; a list of services keeps the id** — clinozy-fe reads it to name the service in the offer form | 2026-12-28 | Claude (reviews) | SCOPE |
| **LO26** — Review: dates outside the app domain | leave · the shared check | **The shared check** on the audit log filter and a notification policy's mute date, which had the same server error | 2026-12-28 | Claude (reviews) | SCOPE |
| **LO27** — Review: a supplier bill's payment deleted after its supplier was deleted | now · a later fix | **A later fix:** what is owed comes back under a deleted supplier — bug 62's symptom by a path no listed bug names; recorded in `plans/pending-and-deferred.md` | 2026-12-28 | Claude (reviews) | AMBER |
