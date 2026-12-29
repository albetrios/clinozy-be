# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-nine-edge-cases-2026-12-29-dmpa)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LN14](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `490c7de` on branch `fix/lane-nine-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Sign in — sessions, email code | `auth/sub-domains/auth-session/`, `auth-method/` | 0 new, 3 changed | users | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Profile | `user/` | 0 new, 2 changed | — | **final (rev 1, confirmed 2026-12-29)** |

Total: **0 routes added, 0 removed**; no field or permission changes.

---

## 1. Sign in — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LN5–LN8, LN13, LN16 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER defaults LN6, LN8.

### 1.3 Tables and relations

`auth.sessions` gains `retired_refresh_tokens` ([db-changes.md](db-changes.md)).

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: public or cookie routes, `200` with `{ data, meta }`.

### 1.6 Objects returned

Unchanged.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | POST | `/auth/refresh` | Renew **(changed: repeats)** | session cookie | |
| 2 | POST | `/auth/email/login` | Sign in by code **(changed: a reason)** | public | |
| 3 | POST | `/auth/email/send-code` | Send a code **(changed: the safety check's reasons)** | public | |

### 1.8 Request details

Unchanged.

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1 | 401 | a key retired more than 60 seconds ago (every session ends), or a made-up one (none ends) |
| 2 | 401 `verification_code_invalid` | a wrong, used or expired code |
| 2, 3 and every captcha-gated route | 401 `captcha_required`, `captcha_invalid` | no safety check, or a refused one |

### 1.10 Rules worth knowing

- `POST /auth/mfa/login` is unchanged: every submission spends its ticket, so after `mfa_code_wrong` or `mfa_locked` the website starts the sign-in again (LN16).
- A repeat answers with the session's current cookie and a new access token; the token before it stops working, as on any renewal.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `auth.http.util.ts`: the next key is derived from the one before it |
| BC2 | `auth-session`: the retired list, the renewal decided under a row lock |
| BC3 | `email-login.service.ts`, `captcha.middleware.ts`: the reasons |
| BC4 | one migration |

### 1.12 Nested sub-domains

None.

---

## 2. Profile — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

LN11, LN12 in [decisions.md](decisions.md).

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PATCH | `/users/me` | Change my profile **(changed: a blank first name)** | signed in | |
| 2 | PATCH | `/users/{user_id}` | Change a user **(changed: as 1)** | platform admin | |

### 2.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1, 2 | 400 `first_name` | blank or only spaces; `null` clears it |

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC5 | `user.dto.ts`: a first name has at least one character |
