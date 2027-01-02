`src/domains/app/sub-domains/branches/`

# Branches

Parent: [app](../../app.overview.md)

## Purpose

A location of an organization: address, contact, GSTIN, opening hours and working days, the
default staff per role, the maps and review links. What a branch owns are its nested sub-domains,
each a folder here (D54): who works there, its rooms, machines and holidays. Table `app.branches`
at the folder root.

## Layout

| File / folder | Role |
| --- | --- |
| `branches.schema.ts` | `app.branches` — columns, CHECKs, indexes, the default-staff keys, `branches_tenant_isolation` RLS |
| `branches.constants.ts` | defaults (tone, state, hours, working days), the format patterns the CHECKs use, `BRANCH_MEMBERSHIP_IDS_MAX` |
| `branches.{dto,validator,serializer,types}.ts` | request shapes, parsing, the typed response allow-list |
| `branches.repository.ts` | reads (full rows with default staff as `mem_` ids; summaries for `/my` — the allow-list in `branchSummaryColumns`), writes, and the default-staff clean-up |
| `branches.service.ts` | `listMine`, `list`, `get`, `create`, `update` — the rules below |
| `branches.controller.ts` / `branches.routes.ts` | the five `/app/branches` routes |
| [`branch-members/`](branch-members/) | `app.branch_members` + `GET`/`PUT /app/branches/{branch_id}/members`; `resolveMembershipIds` (`memberships/memberships.rules.ts`) resolves `membership_ids` for every writer |
| [`branch-rooms/`](branch-rooms/branch-rooms.overview.md) | `app.branch_rooms` + `/app/branches/{branch_id}/rooms…` |
| [`branch-machines/`](branch-machines/branch-machines.overview.md) | `app.branch_machines` + `/app/branches/{branch_id}/machines…` |
| [`branch-holidays/`](branch-holidays/branch-holidays.overview.md) | `app.branch_holidays` + `/app/branches/{branch_id}/holidays…` |
| `seed/` | `seedBranch`, `seedBranchMember` (demo) and `seedBranchesBulk` |

## Routes

One set of permission codes for the whole sub-domain (D12): `branch:read|create|update|delete`.

| Route | Gate | Note |
| --- | --- | --- |
| `GET /app/branches/my` | `organization:read` (every member) | my active branches; a `branch:read` holder gets all (D1) — each with its hours, the address, phone and GSTIN a printed bill carries (D81), its Google `review_link` (or `null`) for the payment received view's review ask (feat-payment-celebration BR1), and the four `default_*_membership_id` a new booking's staff start from — `null` when unset or when that member is no longer active there (#199) |
| `GET /app/branches` | `branch:read` | all active, `include_inactive=true` for retired ones too |
| `GET /app/branches/{branch_id}` | `branch:read` | |
| `GET /app/branches/{branch_id}/contact` | `organization:read` (every member) | the `name`, address, `phone` and `gst_number` a printed paper's header and footer carry (bug 76), of any branch — not worked at, closed — and nothing else |
| `POST /app/branches` | `branch:create` | `membership_ids` = who works there (D13); without it the creator does |
| `PATCH /app/branches/{branch_id}` | `branch:update` | any field, `null` clears an optional one; `membership_ids` sets the team in the same save (LS11) and `meta.removed_members` answers as the members `PUT` does (#202); `expected_updated_at` (C12); `is_active=false` closes it |
| `GET`/`PUT /app/branches/{branch_id}/members` | `branch:update` | PUT sets the exact list; its `meta.removed_members` lists each member it took off, as `{ membership_id, upcoming_appointments }` — their scheduled or confirmed visits here from today on, which stay as they are (#202) |

Beyond the routes, `BranchesService.findPhones` answers the phones of the branches a page of bills
names — open or closed, one read, nothing else of them — through the app's `branchPhones` rule port,
so every invoice carries its own branch's phone (bug 76, fix-bill-print-branch-phone).

## Key invariants

- **Tenant isolation:** ENABLE + FORCE RLS on the organization GUC for every table here.
- **Never deleted (D3):** a branch retires with `is_active=false`; it has no `deleted_at` and is not
  on the deleted-record purge list.
- **One main branch per organization** (`idx_branches_one_main_per_organization`) and **names unique
  per organization, ignoring case** — both a 409.
- **A clinic's first branch is its main branch** (feat-clinic-setup BR1–BR3): `create` writes it as main
  whenever the organization has none, unless the body itself sent `is_main: true`; two first branches at
  once leave one main — the one-main index refuses the loser inside a savepoint and it is written again as
  not main. An explicit `is_main: true` while a main exists is still the 409.
- **Closing after opening:** checked by the DTO when both come in a body, by the service against the
  stored row on a partial update, and by `chk_branches_hours`.
- **Default staff work there (D10, D14):** each default-staff field names one of the branch's live
  members, else a 400; a members `PUT`, a `PATCH` with `membership_ids` and the membership leave
  step clear a field whose member no longer works there. The keys are `(organization_id, default_<role>_membership_id)` →
  `memberships (organization_id, id)` (K8), `ON DELETE SET NULL` on the staff column only.
- **A branch and its team save together (LS11):** `PATCH` with `membership_ids` writes both in one
  transaction; a taken name, a stale save, a default who is not on the new team or a close with
  coming visits leaves the team, the defaults and every field as they were. The default staff it names
  are held with the team, `FOR NO KEY UPDATE` in one id-ordered pass (S3d review): held `FOR SHARE`
  first, two saves naming the same member each waited for the other's share (40P01).
- **A branch with coming visits does not close (LS5, LS6):** `is_active: false` on an open branch
  with live scheduled or confirmed visits from the organization's today on is a 409
  `branch_has_coming_visits` naming the branch and the number. The save holds the branch row while
  it counts and a booking holds it shared, so neither slips past the other (LS9).
- **One lock order for every team save (iteration 21, #202):** a members `PUT`, a `PATCH` with
  `membership_ids` and a member's own branch edit all take member rows `FOR NO KEY UPDATE` (a team
  save: the team, the new members and the default staff named, in one id-ordered pass; a member
  edit: their own row, by its `UPDATE`), then the team lock (`BRANCH_TEAM`, by branch id; a member
  edit holds every team of the organization), then the branch rows in id order, and only then
  `branch_members`; the saved filters after (`holdBranchTeamForSave`). Who worked there is read
  under the team lock, so two saves at once each report exactly whom they removed and hand on the
  open tasks of exactly those (QA #171); someone who joined between the member hold and the team
  lock rolls the hold back and starts it again with them in it, so a member row is never taken
  after a team lock or a branch row. A booking holds the branch row `FOR SHARE`, then the named
  people's `branch_members` rows `FOR SHARE`, and references the people only by foreign key
  (`FOR KEY SHARE`, which `FOR NO KEY UPDATE` never blocks): it waits for nothing a team save holds
  before the branch row, so the two never deadlock (40P01).
- **A closed branch leaves every saved choice (LS10):** a close or a reopen deletes the branch from
  every member's preferences filter.
- **Members are memberships of this organization (K8):** `app.branch_members` keys
  `(organization_id, membership_id)` → `memberships (organization_id, id)`, `ON DELETE CASCADE`.
  An ended membership's rows stay but are hidden from the members list and `/my` (D57); a restored
  membership is back.
- **Stale saves refused (C12):** a `PATCH` with an older `expected_updated_at` is a 409
  (`record_changed`).
- **Value lists** (tone, weekday) come from `@/shared/constants/record-fields.constants.ts`.

## Lifecycle

Created and edited by Owner and Admin (the Branches room); retired, never deleted.
