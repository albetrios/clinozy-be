# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-seven-edge-cases-2026-12-29-pqqe)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LS14](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `4a6e322` on branch `fix/lane-seven-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Branches | `branches/`, `../base-record.*` | 0 new, 1 changed | branch members, appointments | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Membership preferences | `memberships/membership-preferences/` | 0 new, 2 changed | branches | **final (rev 1, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; one optional body field; no permission or success answer changes.

---

## 1. Branches — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LS4–LS9, LS11, LS12 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER defaults LS6, LS8, LS12.

### 1.3 Tables and relations

Unchanged.

### 1.4 Permissions

Unchanged: `branch:update`.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`.

### 1.6 Objects returned

Unchanged.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PATCH | `/branches/{branch_id}` | Change a branch, its team too **(changed: body, refusal)** | `branch:update` | as today |

### 1.8 Request details

| Field | Rule |
| --- | --- |
| `membership_ids` | optional, at most `BRANCH_MEMBERSHIP_IDS_MAX`; the exact list of who works there, as on `POST /branches` and `PUT …/members`; absent leaves the team alone; alone it is a change |

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1 | 409 `branch_has_coming_visits` | `is_active: false` on an open branch with scheduled or confirmed visits from today on; the message names the branch and the number |
| 1 | 400 `membership_ids` | an id that is no member here |
| 1 | 400 on the default's field | a default the same body leaves off the team (D10) |
| 1 | 409 | as today: a taken name, a second main branch, `record_changed` |

### 1.10 Rules worth knowing

- One transaction: any refusal leaves the branch, its team and its defaults as they were.
- A close and a booking wait for each other on the branch row (LS9).
- A member reads the records of every branch they work at, open or closed; new records go to open branches (LS7, LS8).

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `branches.dto.ts`, `branches.service.ts`: `membership_ids` on the change |
| BC2 | `branches.service.ts`, `appointments.repository.ts`: the coming visits, counted under the branch's lock |
| BC3 | `base-record.repository.ts`, `base-record.service.ts`, `payments.ledger.ts`: read by where you work, write to open branches |

### 1.12 Nested sub-domains

None changed.

---

## 2. Membership preferences — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

LS10.

### 2.2 Open questions

None.

### 2.3 Tables and relations · 2.4 Permissions · 2.5 Common · 2.8 Request details

Unchanged.

### 2.6 Objects returned

`branch_ids` — the open branches of the saved choice (empty = every branch).

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/memberships/me/preferences` | My preferences **(changed: open branches)** | as today | |
| 2 | PATCH | `/memberships/me/preferences` | Save them **(changed: open branches)** | as today | as today |

### 2.9 Errors

As today.

### 2.10 Rules worth knowing

- Closing or reopening a branch deletes it from every member's saved choice.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC4 | `membership-preferences.repository.ts`, `.service.ts`: the open branches; the clean-up on a close or reopen |
