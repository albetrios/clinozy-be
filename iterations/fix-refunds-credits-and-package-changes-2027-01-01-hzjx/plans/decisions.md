# fix-refunds-credits-and-package-changes-2027-01-01-hzjx — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2027-01-01 for this run: never ask, decide every choice (the best long-term option, the safest undoable one where money, past records or security are at stake) and list it; it is also the go for every plan approval, review, commit, push, PR and merge. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **RC1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list's iteration 22 is the source, rewritten as `BRIEF.md` | 2027-01-01 | the user | RED |
| **RC2** — Branch | `claude/*` · `fix/refunds-credits-and-package-changes` | **`fix/refunds-credits-and-package-changes`** in both repositories: `claude/*` is refused | 2027-01-01 | the user | RED |
| **RC3** — Push and merge | during the build · once after the freeze | **After the freeze**, latest `main` merged in first; the PR squash-merged once the required checks are green, this repository first | 2027-01-01 | the user | RED |
| **RC4** — Rows that run together | one branch · a worktree per row, merged by the main session | **A worktree per row**; rows that share an own file wait for each other; the shared registries (locale files, route catalog, OpenAPI, overviews) are merged by the main session, since every row adds to them | 2027-01-01 | standing answer | AMBER |
| **RC5** — Past records already wrong (double-counted bills, settled notes, deleted return refunds, refunded packages) | repair by migration · leave and list | **Leave and list** (read-only SQL in the PR): rewriting real money records cannot be undone | 2027-01-01 | standing answer | AMBER |
| **RC6** — Bug 145: how a paid-back package is closed | a `cancelled` status · a `sessions_cancelled` count with `sessions_total` lowered | **The count**: the website open during the deploy only knows active / used_up / expired; `sessions_total` may reach 0 and the page reads "Cancelled" from the count | 2027-01-01 | standing answer | AMBER |
| **RC7** — Bug 145: which sessions go | all left · a number the person gives | **A number given with the refund, at most what is left**; a money-back without it keeps the sessions | 2027-01-01 | standing answer | AMBER |
| **RC8** — Bug 147: a credit used on its own bill | allow · refuse | **Refuse** (409 `credit_own_invoice`): the bill's due would drop with no money in | 2027-01-01 | standing answer | AMBER |
| **RC9** — Bug 148: removing a return's refund | cascade stock and the sale mark · refuse, with a separate "Undo return" | **Refuse alone** (409 `refund_of_return`) and add Undo return, which takes back money, stock and the mark together; the mode can still change | 2027-01-01 | standing answer | AMBER |
| **RC10** — Bug 150: Got it back for a bill already paid | take it as money back · refuse | **Refuse** (409 `invoice_paid`), over the due 409 `more_than_due`: the money is never taken twice | 2027-01-01 | standing answer | AMBER |
| **RC11** — Bug 151: how an advance reaches a bill | move the advance's invoice · a credit from the advance used on the bill | **A credit used on the bill, in one request**: the advance's own day may be closed and a closed day never changes | 2027-01-01 | standing answer | AMBER |
| **RC12** — Bug 155: Reverse after the reversal was deleted | restore the old one · a new one | **A new one**; the unique index counts live reversals only; restoring the old one while a new one is live is refused. Replaces D72(7) "restored, never re-made" | 2027-01-01 | standing answer | AMBER |
| **RC13** — Bug 152 | a date-only field on the server · a fixed time in the website | **Website only**: the time is fixed at the first try and sent on every retry; the server already refuses a changed retry | 2027-01-01 | standing answer | AMBER |
| **RC14** — Bug 185: how a typed Final stays exact | an exact discount amount · the agreed final amount on the line · a website-only rounding | **The final amount** (`final_amount`, not with `discount_percent`): only an exact target makes every round price exact under GST; old lines keep their percent | 2027-01-01 | standing answer | AMBER |
| **RC15** — Bug 185 in medicine sales | later · now | **Now**: same cause, fixed everywhere | 2027-01-01 | standing answer | SCOPE |
| **RC16** — Bug 207: old sales' cost | leave empty (read today's) · freeze at what they show today | **Freeze at today's values**: nothing visible moves at deploy, no money changes, reversible | 2027-01-01 | standing answer | AMBER |
| **RC17** — Bug 207: returns and the margin | later · now | **Now**: "returns take their share out" is a must-not-break and is false today | 2027-01-01 | standing answer | SCOPE |
| **RC18** — Bug 153: a payment that comes back (Undo, a deleted reversal) while a credit was used meanwhile | refuse · take the credit back first | **Take the credit back first**; a brand-new payment over the due stays refused | 2027-01-01 | standing answer | AMBER |
| **RC19** — Route review | — | **Final** as in [routes-final.md](routes-final.md) | 2027-01-01 | standing answer | AMBER |
| **RC20** — Plan approval | — | **Approved** | 2027-01-01 | the user | RED |
