# fix-booking-branches-and-doctors-2027-01-01-lbdt — as built

Baseline: none · KICKOFF.md approved 2027-01-01

The server side of bugs 118, 156, 198, 199 and 202; the website side of all eleven is clinozy-fe's sibling iteration of the same
name. Test files cited below, by path:

- `appointments-branch-rules.integration.test.ts` — `src/domains/app/sub-domains/appointments/__tests__/integration/` (new)
- `branch-members.integration.test.ts` — `src/domains/app/sub-domains/branches/branch-members/__tests__/integration/` (new)
- `branches.integration.test.ts`, `branches.serializer.unit.test.ts` — `src/domains/app/sub-domains/branches/__tests__/`
- `membership.controller.unit.test.ts` — `src/domains/tenancy/sub-domains/membership/__tests__/unit/`

## Rows

| # | Planned | Actually built | Difference | Why | Decision | Commit | Reviewed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | S1 — Bug 199: `GET /app/branches/my` answers the branch's default people (BC1, RC-4) | Each branch answers `default_doctor_membership_id`, `default_front_desk_membership_id`, `default_therapist_membership_id`, `default_pharmacist_membership_id` (membership public ids), each null when unset or when that member is not active; the OpenAPI response map (`tooling/openapi/response-map/schemas/app.ts`) carries them. Tests: `branches.integration.test.ts` › gives a front desk member the branch's default doctor — null when unset or no longer active (#199); `branches.serializer.unit.test.ts` › gives the branch's default staff as membership public ids — what the booking form preselects (#199) | — | — | [BB8](plans/decisions.md) | uncommitted (working tree) | adversarial reviewer sub-agent + main session re-run |
| 2 | S2 — Bugs 198, 202, 118, 156: offering and doctor checks on booking, the shared offering helper, plain refusals (BC2 – BC5, RC-1 – RC-3) | Every booking path — create, walk-in, copy, move, reinstate, restore, and a PATCH of the doctor, therapist or branch — refuses an offering that is switched off, deleted or not sold at the branch (`400` on `offering_id`; a visit whose offering was switched off since still moves and saves notes — only a new offering or a new branch is checked), and a doctor or therapist who does not work at the branch (`400` on the field; a role with `branch:read` — Owner, Admin — is bookable anywhere). One lock order: the offering `FOR SHARE` → the branch row `FOR SHARE` → the member rows `FOR SHARE`. Slots answer `closed_reason: doctor_not_at_branch`. Every `slot_closed` reason has its own sentence (the doctor's hours named, the holiday's label); `appointment_not_movable` has one per status (checked in, completed, cancelled, no-show). A copy leaves out a therapist who left the branch, refuses a doctor who left it, and has its own offering refusals ("… for the copy"). One helper `offerings/offerings.sale.ts` for bookings and bill lines (`invoices.lines.ts`). Tests: `appointments-branch-rules.integration.test.ts` (20 tests, see Limit list) | the helper is `offerings.sale.ts`, not `offerings-sale.util.ts`; "works at the branch" reuses `TasksRepository.membershipReadsBranch`, now `FOR SHARE`, instead of a new branch-members read (BC4); the therapist is checked as the doctor is; reinstate, restore, copy and move carry the same checks; the copy's own wording | the reviews: reinstate, restore and move bypassed the rule, a therapist gap, the copy's wording; reuse before create | [BB3 – BB5, BB7](plans/decisions.md) | uncommitted (working tree) | adversarial reviewer sub-agent + main session re-run |
| 3 | S3 — Bug 202: taking a doctor off a branch answers their upcoming appointments there (BC6, RC-5) | `PUT /app/branches/{branch_id}/members` answers `meta.removed_members` `[{ membership_id, upcoming_appointments }]` (scheduled or confirmed visits there from the organization's today on; empty when no one was removed). The same on `PATCH /app/branches/{branch_id}` when `membership_ids` is sent (the website's branch editor saves the team there). The member add and edit (`POST /tenancy/organization/memberships`, `PATCH …/memberships/{membership_id}`) answer `meta.removed_branches` `[{ branch_id, upcoming_appointments }]`. Nothing is blocked and no visit changes. A team save locks the team → the branch rows (in id order) → the members, the order a booking uses, so the two never deadlock. Tests: `branch-members.integration.test.ts` › nothing removed: the list of removed members is empty; a doctor taken off Vesu: 2 coming visits counted, visits unchanged and readable by the desk; two saves at once take turns: each reports exactly the members it removed; a member edit that takes a doctor off Vesu tells their coming visits there; a booking and a team save taking its default doctor off meet without a deadlock; › a branch save with its team (PATCH) tells the same: removed members and their coming visits; `membership.controller.unit.test.ts` › updateMembership and deleteMembership delegate to service (asserts `meta.removed_branches`) | also the branch PATCH (RC-6) and the member add and edit (RC-7, RC-8); the lock order | a member's branches are also set from the branch editor and the member form, so the count must come from every path that takes a member off; the review found a deadlock between a team save and a booking | [BB6](plans/decisions.md) | uncommitted (working tree) | adversarial reviewer sub-agent + main session re-run |
| 4 | Limit tests, reviews, gates, acceptance on the running app | Every server limit proven by a real test, "two people at once" by real requests sent together (Limit list). Three adversarial reviews; every finding fixed with a test that fails before the fix and passes after (Review). The audit gate's glob finding fixed (Dependency) | the dependency override | the audit gate failed on `main`'s tree | — | uncommitted (working tree) | adversarial reviewer sub-agent + main session re-run |

## Revisions to upcoming rows

None.

## Limit list — proof

All in `appointments-branch-rules.integration.test.ts` unless another file is named.

| Bug | Situation | Test |
| --- | --- | --- |
| 198 | sold at one branch only (also a walk-in) | › an offering sold at Adajan only: refused at Vesu (also a walk-in), booked at Adajan |
| 198 | switched off | › a switched-off offering: refused for a new booking and as a new offering of a visit |
| 198 | old data | › old data: a visit whose offering was switched off since still moves and keeps its notes |
| 198 | two people at once | › two people at once (held): the desk books while the owner switches it off — refused once it commits; › two people at once (real requests): owner limits it to Adajan while the desk books it at Vesu |
| 198 | a copy | › a copy of a visit whose treatment was switched off says so for the copy |
| 199 | a default doctor who left or is not active | `branches.integration.test.ts` › gives a front desk member the branch's default doctor — null when unset or no longer active (#199) |
| 202 | another branch's doctor (create, walk-in, move; slots) | › a Vesu-only doctor: refused at Adajan (create, walk-in, move); the slots say why |
| 202 | Owner and Admin | › owner and admin are booked at any branch; a doctor of both branches at both |
| 202 | two people at once | › two people at once (held): the doctor is taken off Adajan while the desk books them there; › two people at once (real requests): PUT the team without the doctor while the desk books them |
| 202 | one lock order, no deadlock | › a team save holding Adajan (default doctor cleared, doctor removed) and a booking and a walk-in: they wait for the branch, then are refused — never a deadlock; › a team save through the API (default doctor cleared) racing a booking and a walk-in: never a 409 or a 500; `branch-members.integration.test.ts` › a booking and a team save taking its default doctor off meet without a deadlock |
| 202 | every path | › a reinstate and a restore bring a visit back only with a doctor who still works there; › a therapist is booked only at a branch they work at (create, walk-in, change); › a move keeps only people who still work at the branch; a note or a status change still saves; › a copy leaves out a therapist who left the branch; a doctor who left it is refused |
| 202 | old data: the removed doctor's visits | `branch-members.integration.test.ts` › a doctor taken off Vesu: 2 coming visits counted, visits unchanged and readable by the desk |
| 202 | two team saves at once | `branch-members.integration.test.ts` › two saves at once take turns: each reports exactly the members it removed |
| 118 | a longer visit past the doctor's hours; someone took the time meanwhile | › a visit that ends after the doctor leaves names their hours; one that fits books |
| 118 | a real day off, a holiday, a closed day | › a real day off, a holiday, a closed day each say so |
| 156 | a form opened before check-in and saved after | › a checked-in visit: no new length or doctor; notes and reason still save; › a cancelled visit cannot be moved, in plain words |
| 105, 107, 114, 162, 201, 203 | website only | clinozy-fe, same iteration |

## Review

Three adversarial reviewer sub-agents, each over the whole change, then the main session re-ran each finding. They found: a deadlock
between a team save and a booking (the two locked the branch and member rows in opposite orders); reinstate, restore and move
passing a doctor who no longer works at the branch; the therapist not checked at all; and the copy's refusals worded for a new
booking. All fixed, each with a test that fails before the fix and passes after — the "review: every path keeps the branch rules, in
one lock order" group of `appointments-branch-rules.integration.test.ts` and `branch-members.integration.test.ts` › a booking and a
team save taking its default doctor off meet without a deadlock.

## Dependency

`pnpm-workspace.yaml`: the `@fastify/static>glob` and `@sentry/bundler-plugins>glob` overrides move from `^14.0.6` to `^15.0.14`
(GHSA-ph72-6qx5-m2gq, GHSA-w4g8-mp59-hhc3 — no 14.x fix), and the `glob@14>minimatch` entry goes (glob 15 declares a fixed
minimatch); `pnpm-lock.yaml` with it. The audit gate failed without it.

## Summary

- Planned, not built: none.
- Built, not planned: the therapist check; the same checks on reinstate, restore, copy and move; the copy's own refusals and its
  leaving out a therapist who left; the count on `PATCH /app/branches/{branch_id}` and on the member add and edit
  (`meta.removed_branches`); the one lock order; the glob override.
- Follow-ups for the next iteration: none from the server.

## Standing deviations

| Item | Design says | Built as | Since iteration | Decision |
| --- | --- | --- | --- | --- |
| — | — | — | — | — |

## Gates

Run by the main session at Close: `pnpm ci:local --selected`, the application-role tests and `pnpm sonar:scan`; the results are in
`plans/test-report.md`.
