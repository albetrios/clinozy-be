# fix-printed-doses-and-dates-2026-12-29-pmzw — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: decide everything except high-impact choices the project cannot settle, take the best
long-term option, and count this as the go for every approval and review. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **PD1** — Baseline, intake, branch, push | — | Baseline `none`, `brief`; `fix/printed-doses-and-dates` in both repositories; push after the freeze, the server merges first | 2026-12-29 | the user | RED |
| **PD2** — 48, 50: where the days live | read every language's words · a field of their own | **A field, `days`** (1–365), on the shared line of prescriptions and kits: one number has no language, and the note keeps its 200 letters | 2026-12-29 | standing answer | RED |
| **PD3** — Old lines | rewrite them · return them as written | **As written.** A saved prescription is a medical record; the website reads the days of an old note in every language. The lines are `jsonb`: no migration | 2026-12-29 | standing answer | RED |
| **PD4** — 44: how a doctor's paper gets the number | widen `branch:read` · `/branches/my` · a small read | **`GET /app/branches/{branch_id}/contact`** for every member. `/branches/my` lacks a closed branch and one the member does not work at, so papers would still differ; both fields are printed for patients anyway | 2026-12-29 | standing answer | RED |
| **PD5** — 46: tell the owner or drop the word | drop · notify | **Notify,** in the app only: a mail for each lead would be noise. It names the person and opens the lead | 2026-12-29 | standing answer | RED |
| **PD6** — 46: who is told | every new owner · one who can act on it | **An active member who may read leads,** on a new lead made for them too; never the person who assigned it, a claim or a restore | 2026-12-29 | standing answer | RED |
| **PD7** — 46: the same moment | a unique key · the row lock that is there | **The lock:** a `PATCH` holds the lead, so the second write compares with the first one's owner | 2026-12-29 | standing answer | RED |
| **PD8** — Route review and plan approval | — | Final and approved | 2026-12-29 | the user (standing go) | RED |
| **PD9** — A lead given away through its task (review) | leave · the same step | **The same step** as an assignment of the lead: the replaced owner stays involved, the new one is told. Every route that changes the owner now runs it | 2026-12-29 | standing answer | SCOPE |
| **PD10** — A new owner who does not read the lead's branch (review) | tell them · not | **Not told:** the notice names a person and its link would open nothing. The lead is still given, as before | 2026-12-29 | standing answer | SCOPE |
| **PD11** — A website tab from before `days` saves a draft (review) | erased · kept | **Kept:** a line that does not name `days` keeps the saved line's, unless its note now starts with a count — that tab's own way to write them. `null` clears | 2026-12-29 | standing answer | SCOPE |
