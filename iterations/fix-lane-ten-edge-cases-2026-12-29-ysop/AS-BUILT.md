# fix-lane-ten-edge-cases-2026-12-29-ysop — as built

Baseline: none · KICKOFF.md approved 2026-12-29

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Bug 13: the owner is an active member | Change, remove, leave, account deletion, the seat check and the transfer lock the organization, then read the owner. A deletion counts and marks under the person's ownership lock; a transfer and a new organization take it and refuse a marked account (`holdForNewOwner`) | The deletion is decided before it starts, not taken back | The reviews showed a taken-back deletion could leave half an account | LT4, LT18 | `815326f`, `0030a9d`, `5782f53` | 2026-12-29 · Claude (standing go) · `5782f53` |
| 2 | Bugs 14, 15: nobody holds a deleted role | `requireRoleToGive` reads the role `FOR SHARE`, the delete holds it `FOR UPDATE`; a restore checks the roles of the row that came back; `role_ids` without internal numbers | The restore looks after its write | An invite can change the roles in between | LT6, LT7, LT13, LT19, LT22 | `815326f`, `0030a9d`, `5782f53` | 2026-12-29 · Claude (standing go) · `5782f53` |
| 3 | Bug 41: the switches show what is sent | `decideNotificationChannel` serves the dispatch and the switches; `GET` and `PUT` answer 40 switches with `is_enabled`, `is_saved`, `is_locked`; a save keeps the choice of a locked switch | Locked choices kept | A save replaces every choice, and a locked switch does not show the person's own | LT9, LT10, LT17, LT20 | `87f88ca`, `e7d8b87` | 2026-12-29 · Claude (standing go) · `e7d8b87` |
| 4 | Bug 16: one limit for permission codes | `PERMISSION_CODES_MAX` (200) for a role and a key; a test keeps the list of 85 in one key | none | — | LT8 | `3885084` | 2026-12-29 · Claude (standing go) · `3885084` |
| 5 | Repair of owners and roles | `20261229131500_repair_owner_memberships_and_held_roles.sql` | Also an owner invited back with another role; what a person must settle is named in the deploy log | Found by the reviews | LT12, LT21 | `815326f`, `0030a9d`, `5782f53` | 2026-12-29 · Claude (standing go) · `5782f53` |
| 6 | Acceptance, reviews, gates | [acceptance](plans/acceptance.md), [test report](plans/test-report.md) | none | — | — | this commit | 2026-12-29 · Claude (standing go) |

## Revisions to upcoming rows

none.

## Summary

- Planned, not built (deferred — user OK): none.
- Built, not planned: the ownership lock of a person (LT18), choices kept on locked switches (LT17).
- Follow-ups for the next iteration: [pending-and-deferred.md](plans/pending-and-deferred.md).

## Standing deviations

The complete list of where the code differs from the drop.

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | none | — | — | — |
