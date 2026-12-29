# fix-lane-eight-edge-cases-2026-12-29-hljl — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: take every decision yourself (the recommended option), record it here,
never ask. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **LE1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user (full iteration) | RED |
| **LE2** — Branch | `claude/*` · `fix/lane-eight-edge-cases` | **`fix/lane-eight-edge-cases`** in both repositories, from the latest `main` | 2026-12-29 | the user | RED |
| **LE3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in before every push; then the pull request, and a squash merge once every check is green | 2026-12-29 | the user | RED |
| **LE4** — Bug 53: how a return's refund is worked out | each return rounded alone · the rest to the last return · the running share | **The running share:** the line's amount × every pack back so far ÷ packs sold, less what the line gave back before — always adds up, whichever return is last, and heals a line whose earlier returns were rounded the old way | 2026-12-29 | standing answer | RED |
| **LE5** — Bug 65: a return that gives nothing back | refuse with a clear message · take the pack back | **Take the pack back:** the screen offers it and the same pack is accepted beside a paid one. No credit note and no payment of ₹0 — the return's `invoice_credit_note_id` is null; the refund mode sent is kept as sent | 2026-12-29 | standing answer | RED |
| **LE6** — Bug 57: when a delivery is empty | no money · no packs | **No packs** — the order's own rule (both 0 is not received). The bill is ₹0 and reads paid | 2026-12-29 | standing answer | RED |
| **LE7** — Bug 58: what 9999 in one batch counts | units · packs | **Packs** — the limit was written for packs, before a batch counted loose units. A batch takes 9999 × its medicine's units per pack; the message is then true | 2026-12-29 | standing answer | RED |
| **LE8** — Bug 58: an order that could never be received | warn on receive · refuse when saved | **Refuse when saved** a line over 9999 packs, free ones included — they arrive in one batch. An order saved before with more can still be received with fewer packs and the rest as an unexpected item | 2026-12-29 | standing answer | AMBER |
| **LE9** — Bug 58: the other 9999 limits (a sale line, the stock levels) | raise all · leave | **Leave:** no card names them, a sale line of 9999 units is a written limit, and `invoice_items.quantity` shares it with every bill | 2026-12-29 | standing answer | AMBER |
| **LE10** — Bug 60: how an amount in grams or ml is kept | round better on the website · snap to zero · keep the amount exact | **Keep it exact:** the movement takes `measure_quantity`, the server works in the measure on the locked row, and balances keep nine decimals. Snapping hides the error only for some sizes, and 0.4 ml of a 1000 ml bottle would still be lost | 2026-12-29 | standing answer | RED |
| **LE11** — Bug 60: an amount in units equal to what is shown | take it literally · take all | **Take all:** 0.667 of a balance of 0.666666667 empties it; a count of the figure shown changes nothing | 2026-12-29 | standing answer | AMBER |
| **LE12** — Bug 59: what the undo of a delete receives | every line · what that delete took | **What that delete took** — its reverts carry the delete's own time (one transaction), so no new column is needed | 2026-12-29 | standing answer | RED |
| **LE13** — Bug 63: two saves of one new name | a lock per name · insert, and look again when it was taken | **Insert, and look again** (`ON CONFLICT DO NOTHING` waits for the other save) in one shared `findOrInsert`, used by medicines and stock items; no lock to forget elsewhere | 2026-12-29 | standing answer | RED |
| **LE14** — Old data | leave · a migration | **A migration** repairs what the movements prove: a second receipt an undo added, and amounts rounded from grams since the last count. An item that does not add up, or was corrected by hand, is left | 2026-12-29 | the user (nothing partial, existing data included) | RED |
| **LE15** — Rows in parallel | worktree lanes · one checkout | **One checkout for the server**, the website beside it in its own repository: rows 1 and 3 share the find-or-add helper and rows 3 and 4 the stock code | 2026-12-29 | Claude | AMBER |
| **LE16** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed; one optional request field added | 2026-12-29 | standing answer | RED |
| **LE17** — Approval | approve · send back | **Approved** | 2026-12-29 | standing answer | RED |
| **LE18** — Found while reproducing bug 63: two deliveries of one medicine into the same new batch at once | later · now | **Now:** the same look-then-add race, a server error for the second; the second delivery joins the batch | 2026-12-29 | Claude | SCOPE |
