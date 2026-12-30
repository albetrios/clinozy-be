# Clinozy API — final routes, sub-domain by sub-domain (fix-printed-doses-and-dates-2026-12-29-pmzw)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([PD8](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `d7af0a3` on branch `fix/printed-doses-and-dates`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md). Paths are under `/api/v1/app`.

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/app/sub-domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Prescriptions and kits | `patients/` | 0 new, 4 changed | — | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Branches | `branches/` | 1 new | — | **final (rev 1, confirmed 2026-12-29)** |
| 3 | Leads | `leads/` | 0 new, 2 changed | notifications | **final (rev 1, confirmed 2026-12-29)** |

App total: **1 route added, 0 removed**; one line field and one notification type added; no permission changes.

## 1. Prescriptions and kits — final (rev 1, confirmed 2026-12-29)

- **Objects:** a line gains `days` — a whole number 1–365, null or absent when the line names none. `remarks` keeps up to 200 letters, all the note's.
- **Errors:** `days` outside 1–365 or not whole is a 400 on the line.
- **Rules:** a line saved before is returned as written; nothing is rewritten.

## 2. Branches — final (rev 1, confirmed 2026-12-29)

| # | Method | Path | Purpose | Gate | Idem |
| --- | --- | --- | --- | --- | --- |
| 1 | GET | `/branches/{branch_id}/contact` | A paper's footer: `id`, `phone`, `gst_number` | `organization:read` | — |

- **Rules:** any branch of the clinic, closed or not worked at too; 404 for any other id. The rest of a branch keeps `branch:read`.

## 3. Leads — final (rev 1, confirmed 2026-12-29)

- **Rules:** `POST /leads` and `PATCH /leads/{lead_id}` that give the lead to someone other than the caller leave that member one unread
  `lead.assigned` notification — active and holding `lead:read` — whose link is `/organization/<slug>/leads/<lead_id>`. The answers are as today.
