# fix-lane-ten-edge-cases-2026-12-29-ysop — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: take every decision yourself (the recommended option), record it here,
never ask. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **LT1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user (full iteration) | RED |
| **LT2** — Branch | `claude/*` · `fix/lane-ten-edge-cases` | **`fix/lane-ten-edge-cases`** in both repositories, from the latest `main` | 2026-12-29 | the user | RED |
| **LT3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in before every push; then the pull request, and a squash merge once every check is green | 2026-12-29 | the user | RED |
| **LT4** — Bug 13: what keeps two actions on one person apart | one cleverer SQL statement · a lock on the membership · a lock on the organization | **The organization's row,** which a transfer already locks (`lockOrganizationForOwnerChange`): every write that suspends, removes or ends a membership takes it first, then reads the owner. A guard inside one statement reads the other table as it was before the wait, which is the bug | 2026-12-29 | standing answer | RED |
| **LT5** — Bug 13: the person deletes their account while they are made owner | leave · refuse the deletion | **Refuse it** (`409`, as for any owner) before anything of the account is revoked: the memberships end first, and a refusal takes the deletion mark back | 2026-12-29 | standing answer | RED |
| **LT6** — Bug 14: bringing back a person whose role is gone | drop the role · ask for a new role in the request · refuse | **Refuse, naming the role** (`409 membership_role_deleted`), for a main or an extra role. Both ways on exist today: bring the role back, or invite the person again with another role, which gives them their old record | 2026-12-29 | standing answer | RED |
| **LT7** — Bug 15: what keeps giving and deleting a role apart | a lock on the organization · a lock on the role | **The role's row:** giving reads it `FOR SHARE`, deleting takes it `FOR UPDATE` before it looks for members. Two people given the same role never wait for each other | 2026-12-29 | standing answer | RED |
| **LT8** — Bug 16: the limit | keep 50 and say so · allow what the list offers | **Allow what the list offers:** the limit a role already has (200 codes), one constant for both, and a test that the list fits in it. Each code is still checked against what the caller holds | 2026-12-29 | standing answer | RED |
| **LT9** — Bug 41: where the real state is worked out | the website · the server | **The server,** with the one rule the send uses: `GET` and `PUT` answer every type and channel with what happens in the open organization, `is_saved` and `is_locked` | 2026-12-29 | standing answer | RED |
| **LT10** — Bug 41: defaults of channels nothing sends by itself | on · off | **Off** for `SMS` and `WEB_PUSH`: a text message is never sent, and a desktop message needs the browser's yes | 2026-12-29 | standing answer | RED |
| **LT11** — Bug 42: connect Desktop or hide it | hide the column · connect it | **Connect it** on the website, from the bell's own notices; nothing on the server sends it | 2026-12-29 | standing answer | RED |
| **LT12** — Old data | leave · a migration | **A migration:** an owner's suspended or removed membership is active again; a deleted role a live member holds is back, unless a live role has its name (a manager gives that person another role) | 2026-12-29 | the user (nothing partial, existing data included) | RED |
| **LT13** — A member's `role_ids` when the main role is gone | an internal number (today) · left out | **Left out** — an internal number is no id, and says something it should not | 2026-12-29 | standing answer | AMBER |
| **LT14** — Rows in parallel | worktree lanes · one checkout | **One checkout for the server,** the website beside it in its own repository: rows 1 and 2 share the membership service | 2026-12-29 | Claude | AMBER |
| **LT15** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed; two answer fields and one reason added | 2026-12-29 | standing answer | RED |
| **LT16** — Approval | approve · send back | **Approved** | 2026-12-29 | standing answer | RED |
| **LT17** — Found while building the website: a save and a switch the clinic has locked | store what the body says · keep the stored choice | **Keep it,** whatever the body says or leaves out: the switch shows the clinic's decision, so a body that repeats it is not the person's choice (completes LT9) | 2026-12-29 | Claude (website side) | SCOPE |
