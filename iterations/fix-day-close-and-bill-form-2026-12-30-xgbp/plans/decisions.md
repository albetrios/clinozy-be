# fix-day-close-and-bill-form-2026-12-30-xgbp — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-30 for this run: decide everything except high-impact choices the project cannot settle (money, past
records, data loss, security, what cannot be undone, a big change for users), ask those all at once before building, take the best
long-term option, and count this as the go for every approval and review. Every row marked "standing answer" rests on it; the three
rows marked "the user" were asked on 2026-12-30 and answered with the recommended option.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **DC1** — Baseline, intake, branch, push | — | Baseline `none`, `brief`; `fix/day-close-and-bill-form` in both repositories (`claude/*` is refused at push); commit each green row, push once after the gates; the server merges first; bug 73 left for later | 2026-12-30 | the user | RED |
| **DC2** — 80: how a close knows what the person saw | a version on the day · the expected cash on the screen | **The expected cash on the screen**, an optional `expected_cash` on the close: payments never touch the day's row, so a version would not move; optional keeps every older client closing as today | 2026-12-30 | standing answer | RED |
| **DC3** — 80: when it moved | close anyway · refuse | **Refuse with a 409** (`expected_cash_moved`) naming the new amount: the state changed, a re-read and a second close succeed | 2026-12-30 | standing answer | RED |
| **DC4** — 81: which days reopen | every day · today and yesterday | **Today and yesterday**, the agreed rule (website D77): the days the auto-close still leaves open. Older days are put right with a reversal on an open day; a closed day stays closed | 2026-12-30 | standing answer | RED |
| **DC5** — 81: a day reopened late in the evening | closed at the next sweep · a grace | **A full day of grace**: the auto-close skips a day reopened in the last 24 hours, so yesterday reopened at 23:50 is not taken at 00:07 | 2026-12-30 | standing answer | RED |
| **DC6** — 81: the first count after a reopen | lost with the reopen · kept on its event | **Kept on its event**: each close and auto-close event keeps the counted cash, the expected cash and the reason it closed with, so every language reads them; an older close event gets its counted and expected cash from its own text once (the reason of a close undone before this fix was never kept) | 2026-12-30 | standing answer | RED |
| **DC7** — 77: a carried opening when an earlier day closes later | frozen at accept · follows | **Follows** — when a day closes (by a person or the auto-close), the branch's next day, when it is open and its opening was carried, takes the new count, and its log says so; a recount and a closed day never change | 2026-12-30 | the user | RED |
| **DC8** — 77: the reminder for yesterday's money nobody opened | a new route · the day's entries the website already reads | **The day's entries**: the website reads yesterday's payments of the branch (one row) next to the open days; no route changes | 2026-12-30 | standing answer | RED |
| **DC9** — 76: what a print reads of a closed branch | `/branches/my` · the branch's print read | **The branch's print read** (`GET /app/branches/{branch_id}/contact`, every member, open or closed) now also gives the name and address the header prints | 2026-12-30 | standing answer | RED |
| **DC10** — 76: the GSTIN of a reprint | the branch's as it is now · the bill's own | **The bill's own**: every new invoice (a pharmacy sale's included) keeps its branch's GSTIN; every older invoice is filled once with its branch's current GSTIN | 2026-12-30 | the user | RED |
| **DC11** — 79: a give-back from Pending | words only · Undo | **Undo give-back** through the existing delete of the refund (its credit note goes, the credit opens again): open day only, `payment:delete` (Owner, Admin, Accountant). No server change | 2026-12-30 | the user | RED |
| **DC12** — Route review and plan approval | — | Final and approved | 2026-12-30 | the user (standing go) | RED |
