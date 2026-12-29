# fix-lane-nine-edge-cases-2026-12-29-dmpa — route changes

Iteration `fix-lane-nine-edge-cases-2026-12-29-dmpa` · MODE initial (Baseline `none`, [LN1](decisions.md)) · Intake mode `brief` ·
Intake hash `d1ccb864b017` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Sign in | 0 | 3 | 0 |
| Profile | 0 | 2 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — a repeat within a minute answers with the current cookie | POST | `/api/v1/auth/refresh` | session cookie | renew | `BRIEF.md:7` | as planned |
| RC-2 | CHANGED — a wrong code carries `verification_code_invalid` | POST | `/api/v1/auth/email/login` | public | sign in by code | `BRIEF.md:15` | as planned |
| RC-3 | CHANGED — every captcha-gated route carries `captcha_required` or `captcha_invalid` | POST | `/api/v1/auth/email/send-code` and the others | public | safety check | `BRIEF.md:15` | as planned |
| RC-4 | CHANGED — a blank `first_name` is a 400 | PATCH | `/api/v1/users/me` | signed in | change my profile | `BRIEF.md:11` | as planned |
| RC-5 | CHANGED — as RC-4 | PATCH | `/api/v1/users/{user_id}` | platform admin | change a user | `BRIEF.md:11` | as planned |

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1 | refresh | behaviour | 200, 200, 401 and every device signed out | 200 each time | LN7, LN18 |
| RC-2, RC-3 | sign in | error | no `reason` | a `reason` | LN13 |
| RC-4, RC-5 | profile | behaviour | `"   "` is stored as `""` | 400 on `first_name` | LN11 |
