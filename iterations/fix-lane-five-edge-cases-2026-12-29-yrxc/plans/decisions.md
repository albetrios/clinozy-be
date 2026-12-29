# fix-lane-five-edge-cases-2026-12-29-yrxc — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: take every decision yourself (the recommended option), record it
here, never ask. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **LF1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user (full iteration) | RED |
| **LF2** — Branch | the session's `claude/*` · `fix/lane-five-edge-cases` | **`fix/lane-five-edge-cases`** in both repositories, from the latest `main` | 2026-12-29 | the user | RED |
| **LF3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in before every push; then the pull request, and a squash merge once every check is green | 2026-12-29 | the user | RED |
| **LF4** — Scope | the lane's eleven bugs · ten | **Ten.** Bug 66 is not solved in this lane | 2026-12-29 | the user | RED |
| **LF5** — Bug 51: which packs take the discount | the medicine's, always · each pack by its own batch | **Each pack by its own batch.** A sale already writes one bill line per batch, so a sale over old and fresh packs discounts the old ones only. A discount someone sends applies to every pack | 2026-12-29 | standing answer | RED |
| **LF6** — Bug 51: what near expiry means | the window the discount was set for (not stored) · 90 days | **90 days**, the widest window the discount can be set for and the one the website's actions use | 2026-12-29 | standing answer | AMBER |
| **LF7** — Bug 51: a leftover discount | cleared when the last old pack goes · kept without effect | **Kept without effect:** a voided or returned old pack gets it back at once, and a pack that expires on the shelf needs no job. "Remove discount" is always offered | 2026-12-29 | standing answer | AMBER |
| **LF8** — Bug 51: what the bulk remove clears | the window's · every discount | **The window's, and every leftover one** (no near-expiry pack at all). A discount on packs outside the chosen window is still in use and stays | 2026-12-29 | standing answer | AMBER |
| **LF9** — Bug 52: undo after the maker was deleted | refuse · bring the maker back · no maker | **No maker:** the medicine answers `manufacturer: null`. The link stays stored, so bringing the maker back shows it again | 2026-12-29 | standing answer | RED |
| **LF10** — Bug 54: what a stock level counts | every pack · unexpired packs | **Unexpired packs**, in the answer, the filter and the export. `quantity` stays the sum of all batches (MD4) and every batch says `is_expired`, so no field is added | 2026-12-29 | standing answer | RED |
| **LF11** — Bug 55: stock for a deleted medicine | refuse · bring it back | **Bring it back**, in the one guarded stock move every writer uses, with its own audit row — as money owed again brings its supplier back (`bringBackOwedParty`) | 2026-12-29 | standing answer | RED |
| **LF12** — Bug 55: its name was taken meanwhile | rename the old one · refuse | **Refuse**, a `409 record_restore_conflict` that says to rename the other medicine first — the same answer as for a supplier. A return can still be written off | 2026-12-29 | standing answer | AMBER |
| **LF13** — Bug 55: goods received for a deleted medicine | — | The units per pack are read from the medicine, deleted or not: 3 packs of 10 are 30 | 2026-12-29 | standing answer | RED |
| **LF14** — Bug 56: a batch's deleted supplier | check every batch · only a changed one | **Only a changed one.** A kept batch that sends its own supplier back keeps it; a new batch, a changed one and every price need a live supplier | 2026-12-29 | standing answer | RED |
| **LF15** — Old records | leave · repair | **Repair** (one migration): stock in deleted medicines comes back to the list — as "Name (old A1B2)" when the name is taken, as Lane 1's repair does — after goods received as packs instead of units are counted right. Bugs 51, 52, 54 and 56 store nothing wrong | 2026-12-29 | standing answer | AMBER |
| **LF16** — Rows in parallel | worktree lanes · one checkout | **One checkout:** the server rows share the medicines files; the website is built beside them | 2026-12-29 | Claude | AMBER |
| **LF17** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed; no field changes | 2026-12-29 | standing answer | RED |
| **LF18** — Approval | approve · send back | **Approved** | 2026-12-29 | standing answer | RED |
| **LF19** — Review: the same refusal on other lines | leave · fix | **Fixed at its cause:** a purchase order, a draft prescription and a kit keep a line whose medicine was deleted since; a new line still needs a live one (LF14's rule) | 2026-12-29 | Claude (review) | SCOPE |
| **LF20** — Review: the low-stock index | keep · drop | **Dropped:** the filter no longer reads `quantity`, and every stock move paid for it | 2026-12-29 | Claude (review) | SCOPE |
| **LF21** — Review: a delivery the repair cannot count | silent · report | **Reported** with a NOTICE: the right count would pass the 9999 a batch holds, so a person splits it | 2026-12-29 | Claude (review) | SCOPE |
| **LF22** — Review: the demo clinic's sales | keep · follow LF5 | **They follow LF5** too, so the demo never shows a discount the app would not give | 2026-12-29 | Claude (review) | SCOPE |
| **LF23** — Review: the Stock column's order | by every pack · by what can be sold | **A sort `sellable_quantity`** beside `quantity`: a medicine with 500 expired packs read "Out" and sorted as the fullest | 2026-12-29 | Claude (review) | SCOPE |
| **LF24** — Merging clinozy-be #289 (receipts and returns) | one side's code · both | **Both**: a receipt takes its GST, cost and locks from #289 and still brings a deleted medicine back, counted in units; #289's cost repair runs before this iteration's | 2026-12-29 | Claude (merge) | SCOPE |
| **LF25** — Merging clinozy-be #288 (lane eight: receipts, returns, big batches) | one side's code · both | **Both**; this iteration's migrations run after lane eight's, so the repair may fill a batch to 9999 packs in units | 2026-12-29 | Claude (merge) | SCOPE |
| **LF26** — Bug 66, added by the user while the gates ran (replaces LF4) | a server change · none | **None**: the server bills each pack at the MRP printed on it; the screen showed another bill, fixed in clinozy-fe | 2026-12-29 | the user; Claude (check) | SCOPE |
