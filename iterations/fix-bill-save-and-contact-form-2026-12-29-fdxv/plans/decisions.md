# fix-bill-save-and-contact-form-2026-12-29-fdxv — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **BF1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user (full iteration, never lite) | RED |
| **BF2** — Branch | `claude/*` · `fix/bill-save-and-contact-form` | **`fix/bill-save-and-contact-form`** in both repositories, from the latest `main` | 2026-12-29 | the branch rule | RED |
| **BF3** — Push policy | during the build · once after the freeze | **After the freeze**; the server merges first, each by squash once every required check is green, with no conflict and no open thread | 2026-12-29 | the user | RED |
| **BF4** — Bug 15: what a custom preference may hold (launch CT14: small English letters and digits, a letter first) | any language · English, a number first | **English letters and numbers, a number may come first.** Everything else, Hindi and Gujarati included, is refused with a message and stays in the box. Supersedes CT14’s "a letter first" only | 2026-12-29 | the user | RED |
| **BF5** — Bug 12: packages it already erased | restore the proven, list the rest · only list · leave | **Restore the proven, list the rest** in the deploy log | 2026-12-29 | the user | RED |
| **BF6** — Bug 13: a package cut to 1 whose bill, price list and audit log no longer show it was one | accept · show every unclear one | **Accepted** — it stays off the Packages page as today and can still be used in New treatment | 2026-12-29 | the user | RED |
| **BF7** — Bug 12: which line keeps its sessions | every kept line · only lines whose item changed category | **Every kept line keeps what it sold**, whatever its item is today; a kept line that sold none sells none later. Only another item or quantity changes them | 2026-12-29 | the bug’s best fix | AMBER |
| **BF8** — Bug 13: how "what was sold" is known | a flag · the sessions sold · the sessions sold per unit | **The sessions one unit was sold with**, kept beside the package; with the line’s quantity it says what was sold. A new quantity needs no second write, and the previous release’s writes stay right during a deploy | 2026-12-29 | agent-os (expand / contract) | AMBER |
| **BF9** — Bug 13: a single treatment raised to several sessions by hand | a package, as today · not a package | **A package, as today** — more than one session now, or sold with more than one | 2026-12-29 | keeps today’s behaviour | AMBER |
| **BF10** — Bug 13: the renewal idea reads the same question ("a package almost used up") | the same rule · leave | **The same rule in one place** | 2026-12-29 | reuse before you create | AMBER |
| **BF11** — Bug 12 repair: what proves an erased package | — | The line has an item that sells no sessions today, its category changed after the sale and before the bill was changed, its price-list sessions are more than one and did not change since the sale, no extra-sessions offer, credit note, later purchase or unexplained sessions edit makes the number doubtful. Anything less is listed | 2026-12-29 | agent-os (the two repairs of 2026-12-28) | AMBER |
| **BF12** — Route review | — | **Final** — both sub-domains, with the plan the user approved | 2026-12-29 | the user | RED |
| **BF13** — Approval | — | **Approved, run to the end**; stop only for a new limit, a change of scope or a blocker | 2026-12-29 | the user | RED |
