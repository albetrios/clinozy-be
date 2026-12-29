# fix-lane-ten-edge-cases-2026-12-29-ysop — route changes

Iteration `fix-lane-ten-edge-cases-2026-12-29-ysop` · MODE initial (Baseline `none`, [LT1](decisions.md)) · Intake mode `brief` ·
Intake hash `4725642a3023` · 2026-12-29.

| Area | NEW | CHANGED | REMOVED |
| --- | --- | --- | --- |
| Tenancy | 0 | 6 | 0 |
| User | 0 | 3 | 0 |

| # | Change | Method | Path | Access | Operation | Source | Built |
| --- | --- | --- | --- | --- | --- | --- | --- |
| RC-1 | CHANGED — waits for an ownership transfer; a role being deleted is refused | PATCH | `/api/v1/tenancy/organization/memberships/{membership_id}` | membership · update | change a member | `BRIEF.md:7, 9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-2 | CHANGED — waits for an ownership transfer | DELETE | `/api/v1/tenancy/organization/memberships/{membership_id}` | membership · delete | remove a member | `BRIEF.md:7` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-3 | CHANGED — refused when a role is gone | POST | `/api/v1/tenancy/organization/memberships/{membership_id}/restore` | membership · delete | undo a removal | `BRIEF.md:8` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-4 | CHANGED — a role being deleted is refused | POST | `/api/v1/tenancy/organization/memberships` | membership · create | invite a member | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-5 | CHANGED — a role being given is refused | DELETE | `/api/v1/tenancy/organization/roles/{role_id}` | role · manage | delete a role | `BRIEF.md:9` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-6 | CHANGED — up to 200 codes | POST | `/api/v1/tenancy/organization/api-keys` | api key · manage | create a key | `BRIEF.md:10` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-7 | CHANGED — the full list with the real state | GET | `/api/v1/users/me/notification-preferences` | self | read the switches | `BRIEF.md:11` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-8 | CHANGED — answers as RC-7 | PUT | `/api/v1/users/me/notification-preferences` | self | save the switches | `BRIEF.md:11` | as proposed ([AS-BUILT](../AS-BUILT.md)) |
| RC-9 | CHANGED — refused, with nothing revoked, for a person just made owner | DELETE | `/api/v1/users/me` | self | delete the account | `BRIEF.md:7` | as proposed ([AS-BUILT](../AS-BUILT.md)) |

Leaving an organization and the ownership transfer keep their answers; both now take turns with the others.

## Before → after

| # | Route | What changes | Before | After | Why |
| --- | --- | --- | --- | --- | --- |
| RC-1, RC-2 | member change, removal | behaviour | could suspend or remove a person being made owner | `403 owner_membership_fixed` for whichever is second | LT4 |
| RC-3 | member restore | errors | `200`, with a role that is gone | `409 membership_role_deleted` | LT6 |
| RC-1, RC-4 | member change, invite | behaviour | could give a role being deleted | `400` on `role_ids` | LT7 |
| RC-5 | role delete | behaviour | could delete a role being given | `409` | LT7 |
| RC-1 – RC-4 | member answers | output | an internal number in `role_ids` for a role that is gone | left out | LT13 |
| RC-6 | key create | input | at most 50 codes | at most 200, the limit of a role | LT8 |
| RC-7, RC-8 | switches | output | saved choices only | every type and channel, `is_saved`, `is_locked` | LT9, LT10 |
| RC-9 | account delete | behaviour | could delete a person just made owner | `409` | LT5 |
