# fix-privacy-prices-and-messages-2027-01-01-lotj — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2027-01-01 for this run: never ask, decide every choice (the best long-term option, the safest
undoable one where it is high-impact) and list it; it is also the go for every plan approval, review, commit, push,
pull request and merge. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **SP1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — iteration 23 of the bug list, rewritten as `BRIEF.md` | 2027-01-01 | standing answer | RED |
| **SP2** — Branch | `claude/*` · `fix/privacy-prices-and-messages` | **`fix/privacy-prices-and-messages`** in both repositories: `claude/*` is refused | 2027-01-01 | standing answer | RED |
| **SP3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in first; a squash merge once the required checks are green, this repository first | 2027-01-01 | standing answer | RED |
| **SP4** — Bug 104: which stopped messages may not be sent again | only `reminder_stopped` · also a booking message whose visit is cancelled, missed, deleted or moved since | **Both**: a message the app stopped, and any booking message whose visit no longer stands as it was when the message was made — a real failure of a message whose visit still stands can be sent again | 2027-01-01 | standing answer | AMBER |
| **SP5** — Bug 104: the refusal | 409 `transition_not_allowed` · 409 with its own reason | **409 with its own reason** and a sentence saying why, so the screen can say it; the stopped entry itself is left as it is (no saved message is changed) | 2027-01-01 | standing answer | AMBER |
| **SP6** — Bug 178: how the desk learns the billed price | send the lowest price to everybody · send the price billed today | **The price billed today**, worked out by the invoice's own rule (`billedPriceOf`), per branch and for all branches; the lowest price stays out of the answer for roles that may not read it | 2027-01-01 | standing answer | AMBER |
| **SP7** — Bug 182: an Extra sessions offer on a product or consultation | give the free item · refuse it | **Refuse it** on a new save, and name no offer on a bill line that gives no sessions. Giving a free product would change stock and money; refusing changes nothing saved | 2027-01-01 | standing answer | AMBER |
| **SP8** — Bug 182: offers saved before the change that name a product | change them · leave them | **Left**: readable, pausable, renamable; a save that touches the kind, value or items must end without the product. No saved record is changed | 2027-01-01 | standing answer | AMBER |
| **SP9** — Route review | — | **Final** — the two read changes and the two refusals in `routes-final.md` | 2027-01-01 | standing answer | AMBER |
| **SP10** — Approval | — | **Approved** by the standing answer | 2027-01-01 | standing answer | RED |
