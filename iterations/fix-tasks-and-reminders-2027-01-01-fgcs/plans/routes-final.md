# Clinozy API — final routes, sub-domain by sub-domain (fix-tasks-and-reminders-2027-01-01-fgcs)

**Route review final — 2027-01-01.** Every sub-domain is confirmed ([TR13](decisions.md)); the frontend may kick off on these routes.

Started from `main` at `ebd8514` on branch `fix/tasks-and-reminders`. Shaped by
[`routes-final-template.md`](../../../docs/design-workflow/process/routes-final-template.md).

## Sub-domains (in build order)

| # | Sub-domain | Folder (`src/domains/…`) | Routes | Builds on | Status |
| --- | --- | --- | --- | --- | --- |
| 1 | Tasks | `app/sub-domains/tasks/` | 0 new, 0 changed | billing (invoices, pending credits), patients, appointments, leads | **final (rev 1, confirmed 2027-01-01)** |

App total: **0 routes added, 0 removed, 0 changed**; no table, field or permission code added.

---

## 1. Tasks — final (rev 1, confirmed 2027-01-01)

### 1.1 Decisions

TR4 – TR8, TR12 in [decisions.md](decisions.md).

### 1.2 Open questions

None blocking; AMBER default TR6.

### 1.3 Tables and relations

Unchanged.

### 1.4 Permissions

Unchanged.

### 1.5 Common to every route

Unchanged.

### 1.6 Objects returned

Unchanged — a task's `title` and `why` now follow its bill or credit while it is open.

### 1.7 Routes

None changed.

### 1.8 Request details

Unchanged.

### 1.9 Errors

Unchanged.

### 1.10 Rules worth knowing

- `payment_due` and `settle_by`: an open or snoozed task takes its record's live words at each run (WC-1).
- `payment_due`: the occasion is the bill's creation or its last close because paid in full (WC-2).
- `next_visit`: a follow-up date before today no longer blocks (WC-3).
- Re-target: a booking before today no longer blocks (WC-4).

### 1.11 Code changes

The task-rule conditions and the task-rules repository (the run); their unit / integration tests; `tasks.overview.md`.

### 1.12 Nested sub-domains

`task-rule-settings` — unchanged.
