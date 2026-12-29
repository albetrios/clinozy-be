# Clinozy API — final routes, sub-domain by sub-domain (fix-lane-ten-edge-cases-2026-12-29-ysop)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([LT15](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `490c7de` on branch `fix/lane-ten-edge-cases`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Team — members, roles, API keys | `tenancy/sub-domains/` | 0 new, 6 changed | — | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Account — notification switches, account delete | `user/` | 0 new, 3 changed | notification rules | **final (rev 1, confirmed 2026-12-29)** |

Total: **0 routes added, 0 removed**; two answer fields and one reason added; no permission changes.

---

## 1. Team — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

LT4, LT6–LT8, LT12, LT13 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER default LT13.

### 1.3 Tables and relations

Unchanged; the repair is in [db-changes.md](db-changes.md).

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`, `204` on delete.

### 1.6 Objects returned

A member's `role_ids` holds live roles only; empty when the main role is gone and there is no extra one.

### 1.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | PATCH | `/tenancy/organization/memberships/{membership_id}` | Change a member **(changed: takes turns)** | as today | as today |
| 2 | DELETE | `/tenancy/organization/memberships/{membership_id}` | Remove a member **(changed: takes turns)** | as today | as today |
| 3 | POST | `/tenancy/organization/memberships/{membership_id}/restore` | Undo a removal **(changed: every role must be live)** | as today | as today |
| 4 | POST | `/tenancy/organization/memberships` | Invite **(changed: takes turns with a role delete)** | as today | as today |
| 5 | DELETE | `/tenancy/organization/roles/{role_id}` | Delete a role **(changed: takes turns with giving it)** | as today | as today |
| 6 | POST | `/tenancy/organization/api-keys` | Create a key **(changed: up to 200 codes)** | as today | as today |

### 1.8 Request details

`scopes`: 1 to 200 codes, each once, each held by the caller.

### 1.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 1, 2 | 403 `owner_membership_fixed` | the person was made owner a moment before |
| 1, 4 | 400 `role_ids` | a role was deleted a moment before |
| 3 | 409 `membership_role_deleted` | a role the person held is deleted; the message names it |
| 5 | 409 | somebody got the role a moment before |

### 1.10 Rules worth knowing

- The owner of an organization is always an active member of it.
- A live member never holds a deleted role.

### 1.11 Code changes

| # | Change |
| --- | --- |
| BC1 | `membership.service.ts`: every write that suspends, removes or ends a membership locks the organization first |
| BC2 | `member-role.repository.ts`, `member-role.service.ts`: a role read `FOR SHARE` to give it, `FOR UPDATE` to delete it |
| BC3 | `membership.service.ts`: the restore checks its roles; `role_ids` without internal numbers |
| BC4 | `organization-api-key.dto.ts`, `member-role-permission.dto.ts`: one limit |

### 1.12 Nested sub-domains

None.

---

## 2. Account — final (rev 1, confirmed 2026-12-29)

### 2.1 Decisions

LT5, LT9–LT11.

### 2.2 Open questions

None.

### 2.3 Tables · 2.4 Permissions · 2.5 Common

Unchanged.

### 2.6 Objects returned

One entry per notification type and channel, 40 in all: `notification_type`, `channel`, `is_enabled` (what happens in the
open organization), `is_saved` (the person chose), `is_locked` (a choice changes nothing: always sent, or the organization
forces or mutes it).

### 2.7 Routes

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/users/me/notification-preferences` | Read the switches **(changed: the full list)** | self | as today |
| 2 | PUT | `/users/me/notification-preferences` | Save the switches **(changed: answers as 1)** | self | as today |
| 3 | DELETE | `/users/me` | Delete the account **(changed: LT5)** | self | as today |

### 2.8 Request details

Unchanged: `preferences` replaces every saved choice; a type and channel left out goes back to its default.

### 2.9 Errors

| Route | Status | When |
| --- | --- | --- |
| 3 | 409 | the person owns an organization, also when they were made owner a moment before |

### 2.10 Rules worth knowing

- One rule decides what is sent and what the switches show: mute, always sent or mandatory, the person's choice, the
  organization's default, the channel's default (Email and In-app on, SMS and Desktop off).
- A desktop message is never forced: only a mute locks it.

### 2.11 Code changes

| # | Change |
| --- | --- |
| BC5 | `notification-decision.util.ts` (new, notify): the rule, used by the dispatch and by the switches |
| BC6 | `user-notification-preferences.*`: the full list, through a port to notify's rules |
| BC7 | `user.service.ts`, `organization.service.ts`: counting what a person owns and marking their deletion hold one lock, which making them an owner holds too ([LT18](decisions.md)) |

### 2.12 Nested sub-domains

None.
