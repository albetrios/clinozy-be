# fix-medicine-stock-returns-2026-12-29-kqul — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's message of 2026-12-29: fix the five bugs, take the steps without asking, but never accept a limit alone. The limits
found while planning were asked together (MS4–MS6).

| # | Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- | --- |
| MS1 | What this iteration does | bugs 6–10 / more | Bugs 6–10 only, both repositories, full process | 2026-12-29 | the user's message | RED |
| MS2 | Push policy | during the build / once after the freeze | Push, open the pull requests and merge without asking, once every required check is green; the server merges first | 2026-12-29 | the user's message | RED |
| MS3 | Stops between steps | stop / run on | Run on to the end; stop only for a limit, a scope change or a RED question | 2026-12-29 | the user's message | RED |
| MS4 | Past credits and received bills the bugs left wrong (6, 7, 8) | leave / correct automatically | Leave them; only buying rates are corrected | 2026-12-29 | the user, asked | RED |
| MS5 | A pack cost that is not a whole paisa (7) | whole paise / four decimals | Whole paise, at most half a paisa a pack | 2026-12-29 | the user, asked | RED |
| MS6 | Free packs in a pack's cost (7) | as today / spread the bill | As today: every pack at the full rate | 2026-12-29 | the user, asked | RED |
| MS7 | What a batch's and a supplier's rate mean (7) | the cost with GST / the bare rate and a switch | The cost of one pack with GST, everywhere; the order alone keeps the rate as typed | 2026-12-29 | bug 7, best fix | AMBER |
| MS8 | The price a rate-less batch is returned at (6) | supplier price / always ask | The batch's rate, else the chosen supplier's price, else a pack price the form asks for; a rate of 0 counts as none; none of the three is refused | 2026-12-29 | bug 6, best fix | AMBER |
| MS9 | The amount shown and the amount saved differ because a price changed meanwhile (6) | save the new one / refuse | The form sends the amount it shows; another one is refused as changed, and Reload shows the new amount | 2026-12-29 | limit check | AMBER |
| MS10 | GST of an unexpected item (8) | the order's / inclusive | The order's choice, decided by the server too, so an open old page is right as well; a medicine already on the order takes that line's percent | 2026-12-29 | bug 8, limit check | AMBER |
| MS11 | A receive on an order changed meanwhile (9) | only when lines changed / any change | Any change since the form was opened is refused as changed, so a colleague's supplier or note is not lost either | 2026-12-29 | limit check | AMBER |
| MS12 | Units per pack of a past credit (10) | the medicine's of today / kept on the credit | Kept on the credit: a medicine whose units per pack change later does not change past credits | 2026-12-29 | limit check | AMBER |
| MS13 | Old rates (7) | repair in the migration / by hand | The migration adds the GST where the last received line proves the bare rate; a rate changed by hand since stays | 2026-12-29 | bug 7, best fix | AMBER |
| MS14 | Receipts the old release writes while the new one is deployed (7) | ignore / complete them | A temporary trigger completes them, as migration 20261104043911 does | 2026-12-29 | limit check | AMBER |
| MS15 | Where new texts come from | one person for all iterations / here | Here, in all eleven languages: the bugs cannot be finished without them | 2026-12-29 | as iteration 1 | AMBER |
| MS16 | Route review | — | Final: medicines, suppliers and purchase orders | 2026-12-29 | the user's go | RED |
| MS17 | Approval | — | Approved | 2026-12-29 | the user's go | RED |
| MS18 | A whole order sent back in tablets: one tablet's rounded rate × the tablets, or exact (6, 7) | accept half a paisa a tablet / exact | Exact: the units' share of the pack's price, rounded once; the credit keeps the pack's price | 2026-12-29 | the user, asked after the review | RED |
| MS19 | Old extras of another medicine saved as GST inside on a "GST on top" order (7) | leave / add the GST | Leave: nothing stored proves which was meant | 2026-12-29 | the user, asked after the review | RED |
| MS20 | Open old pages after the update: the supplier's price now has its GST (7) | must-have update / normal | A must-have update: the website's minimum version is its next release | 2026-12-29 | the user, asked after the review | RED |
| MS21 | An order with GST inside on one line and on top on another (8) | the order's choice / the line's | An extra of an ordered medicine takes that line's own GST; the first line wins | 2026-12-29 | review finding | SCOPE |
| MS22 | How the old release's writes are told apart (7) | by their shape / this release says so | This release marks its own transactions; the trigger completes the others, extras included | 2026-12-29 | review finding | SCOPE |
| MS23 | Two receipts of the same medicines at once (9) | the database refuses one / they wait for each other | A receipt first locks its medicines' batches, then the medicines, in one order: the second waits and both go in | 2026-12-29 | review finding | SCOPE |
