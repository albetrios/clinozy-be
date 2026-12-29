# fix-lane-nine-edge-cases-2026-12-29-dmpa — decisions

Add-only. Kind: `RED` (answered by the user), `AMBER` (safe default, still open), `SCOPE` (during implementation).

The user's instruction of 2026-12-29 for this run: take every decision yourself (the recommended option), record it
here, never ask. Every row marked "standing answer" rests on it.

| Question | Options | Decision | Date | Who | Kind |
| --- | --- | --- | --- | --- | --- |
| **LN1** — Baseline and intake | Baseline `none`, `brief` · a Baseline | **Baseline `none`, `brief`** — the bug list is the source, rewritten as `BRIEF.md` | 2026-12-29 | the user (full iteration) | RED |
| **LN2** — Branch | the session's `claude/*` · `fix/lane-nine-edge-cases` | **`fix/lane-nine-edge-cases`** in both repositories, from the latest `main` | 2026-12-29 | the user | RED |
| **LN3** — Push policy | during the build · once after the freeze | **After the freeze**, the latest `main` merged in before every push; then the pull request, and a squash merge once every check is green | 2026-12-29 | the user | RED |
| **LN4** — Which bugs have a server part | — | **39, 45, 49** (40 left by LN16). 49 is listed as the website's, but a language the server lacks can only be said by the website, which needs a machine reason to know the refusal | 2026-12-29 | standing answer | RED |
| **LN5** — Bug 39: which repeats are one browser | the one key before the current · every key retired a short while ago | **Every key retired within the window**, each measured from its own retirement; a repeat never extends it. An older audit left this as a known limitation; the bug list and the brief ask for the fix | 2026-12-29 | standing answer | RED |
| **LN6** — Bug 39: how long | 10 s · 60 s | **60 s.** The website waits 30 s for an answer and then asks once more with the same cookie, so 10 s signed people out on one lost answer. 60 s is the usual upper bound for this window | 2026-12-29 | standing answer | AMBER |
| **LN7** — Bug 39: what a repeat gets | a new key each time · the session's current key | **The current key.** Each key is derived from the one before it, so the server can name the current one again without storing it. Otherwise a late answer leaves the browser with a key already retired, and the next renewal minutes later signs the person out everywhere | 2026-12-29 | standing answer | RED |
| **LN8** — Bug 39: where retired keys live | the two old columns · a list on the session | **A list on the session** (hash and time, at most twenty). The two old columns are still written for the release before this one and dropped later (expand, then contract) | 2026-12-29 | standing answer | AMBER |
| **LN9** — Bug 40: after a wrong code | the right code works · back to the first step | **The right code works** (the card's way one). The lock after ten wrong codes counts per person across tickets, so nothing is easier to guess | 2026-12-29 | standing answer | RED |
| **LN10** — Bug 40: when the ticket is spent | on the first submission · by the code that signs in | **By the code that signs in**, atomically: of two right submissions one gets a session, and the refused one spends no recovery code | 2026-12-29 | standing answer | RED |
| **LN11** — Bug 45: a blank first name on the server | store it · turn it into none · refuse | **Refuse with a 400**; `null` still clears it, as documented | 2026-12-29 | standing answer | RED |
| **LN12** — Bug 45: names already blank | repair · leave | **Leave:** the name typed before is not kept anywhere, and the screens treat a blank one as none | 2026-12-29 | standing answer | AMBER |
| **LN13** — Bug 49: the reasons | — | `verification_code_invalid`, `captcha_required`, `captcha_invalid` | 2026-12-29 | standing answer | RED |
| **LN14** — Route review | confirm · change | **Confirmed, final (rev 1)** — 0 routes new, 0 removed; no field changes | 2026-12-29 | standing answer | RED |
| **LN15** — Approval | approve · send back | **Approved** | 2026-12-29 | standing answer | RED |
| **LN16** — Bug 40, replaces LN9 and LN10 | the right code works (way one) · back to the first step (way two) | **Way two:** the server does not change; the website says “Wrong code. Please sign in again” and goes back to the start. The plan went back to planning for it; no server code of LN9 or LN10 was committed | 2026-12-29 | the user | RED |
| **LN17** — Approval after LN16 | approve · send back | **Approved** | 2026-12-29 | standing answer | RED |
| **LN18** — Review: a late answer can still leave a retired key (replaces LN5 and LN8) | a list of retired keys · one rotation per window | **One rotation per 60 s.** Until then every renewal is answered with the current key, whatever order the answers arrive in. A retired key's window then always ends before the next one is retired, so the one previous key the table already keeps is enough: no new column, no migration | 2026-12-29 | Claude (review) | SCOPE |
| **LN19** — Review: why 60 s (corrects LN6) | 10 s · 60 s | **60 s stays.** LN6 named the wrong wait: the website gives up on a renewal after about 11 s (5 s, a pause, 5 s), not 30 s. A person reloads after that, so 10 s was over before the reload | 2026-12-29 | Claude (review) | SCOPE |
| **LN20** — Review: two false alarms | leave · fix | **Fixed:** a repeat that finds its session just signed out or expired gets a plain 401 and ends no other device; the access token's cache entry is dropped after the commit, so a slow Redis never holds the lock the next repeat waits for | 2026-12-29 | Claude (review) | SCOPE |
| **LN21** — Review: a provider's blank name | leave · fix | **Fixed with bug 45:** a Google or GitHub name of only spaces is stored as none | 2026-12-29 | Claude (review) | SCOPE |
