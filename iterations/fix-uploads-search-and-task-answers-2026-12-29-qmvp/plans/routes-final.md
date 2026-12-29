# Clinozy API — final routes, sub-domain by sub-domain (fix-uploads-search-and-task-answers-2026-12-29-qmvp)

**Route review final — 2026-12-29.** Every sub-domain is confirmed ([UA12](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `54978e8` on branch `fix/uploads-search-and-task-answers`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md).

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Uploads | `upload/` | 0 new, 2 changed | tenancy (permissions) | **final (rev 1, confirmed 2026-12-29)** |
| 2 | Tasks | `app/sub-domains/tasks/` | 0 new, 1 changed | appointments, check-ins, reviews | **final (rev 2, confirmed 2026-12-29)** |

App total: **0 routes added, 0 removed**; one optional request field added; no permission code added.

---

## 1. Uploads — final (rev 1, confirmed 2026-12-29)

### 1.1 Decisions

UA4 – UA8 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER default UA8.

### 1.3 Tables and relations

Unchanged.

### 1.4 Permissions

No new code. An `organization-file` is admitted with `upload:manage`, or with every code of one line:

| Record that takes the file | Codes |
| --- | --- |
| patient photo, patient report | `patient:update` and `patient:clinical_record:read` |
| patient review | `patient_review:create`, or `patient_review:update` |
| payment | `payment:create`, or `payment:update` |
| contact message | `contact_activity:create`, or `contact_activity:update` |

### 1.5 Common to every route

As today: Bearer, `200` with `{ data, meta }`; `403` with reason `missing_permission`, or `mfa_required`.

### 1.6 Objects returned

Unchanged.

### 1.7 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 1 | POST | `/uploads` | who may call it (1.4) for `organization-file`; the logo keeps `upload:manage` |
| 2 | POST | `/uploads/{upload_id}/confirm` | who may call it (1.4) for one's own `organization-file`; anyone else's keeps `upload:manage` |

`GET` and `DELETE /uploads/{upload_id}` are unchanged: `upload:manage`.

---

## 2. Tasks — final (rev 2, confirmed 2026-12-29)

### 2.1 Decisions

UA16 – UA18 in [decisions.md](decisions.md).

### 2.2 Open questions

None.

### 2.3 Tables and relations

Unchanged.

### 2.4 Permissions

Unchanged: `task:update`.

### 2.5 Routes

| # | Method | Path | Change |
| --- | --- | --- | --- |
| 3 | POST | `/app/tasks/{task_id}/resolve` | optional `record_saved` (boolean): with `true`, a task the rules closed by themselves takes `done`, `happy` or `log_check_in` with its words and note for 15 minutes instead of a `409 transition_not_allowed`; `is_resolved_automatically` is then true beside `resolved_by_membership_id` |
