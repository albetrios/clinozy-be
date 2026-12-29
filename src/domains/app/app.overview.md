`src/domains/app/`

# App (the app's own records)

## Purpose

The organization's own records for the launch iteration (`iterations/launch-2026-09-30-jxmr/`), served
under `/api/v1/app` and stored in the Postgres `app` schema. It starts with the branches an organization
works from and who works in each; patients, appointments, billing and the rest join it row by row
as the launch's ROUTE builds them.

## Key invariants

- Every table is organization-scoped: ENABLE + FORCE RLS on the signed `org` claim; routes carry no
  organization segment.
- Permission codes are per resource (`branch:read|create|update|delete`, `app.permissions.ts`),
  granted to TEAM owners and the Admin role by default.
- Everyday reads every member needs (`GET /app/branches/my`) are gated by `organization:read` only;
  management routes by the resource's codes.
- What a member reads follows where they work, open or closed; what they create or move goes to an
  open branch — `listVisibleBranchIds`, with `openOnly` for a write or a pick
  (fix-lane-seven-edge-cases LS7, LS8); a task about a record goes where the record is. Money at a
  closed branch — its bills, payments, returns, reopened days — is read, not changed, without
  `branch:read` (LS20).
- A person's branches are `app.branch_members` rows on their membership (D9) — an ended
  membership's rows stay but drop out of every list (D57); a restore brings them back.
- Every write (POST / PUT / PATCH / DELETE) passes one guard registered on the routes plugin
  (`app-plan-access.ts`): a clinic without a paid plan past its grace answers 403
  `organization_read_only`, reads stay open (owner decision D3; only while
  `BILLING_READ_ONLY_ENFORCED` is on). The check is billing's `SubscriptionService`, reached through
  the `planAccess` port the composition root wires.
- Every record write reads its row `FOR UPDATE` in its unit of work, and an action's allowed
  statuses ride in its `UPDATE` too (G2-1).
- A write that gives a record to a member (a lead's or a task's owner, a claim, who handles a contact)
  keeps that member's row `FOR SHARE` until it commits (`isOwner` on the reference): a member who is
  leaving at that moment is refused with the usual 400, or the leave step gives this record back too.
  The record is locked before the member; if a removal crosses a new claim of the member's own lead,
  Postgres ends one of the two with 409 `errors:resourceBusy`, and a retry succeeds.
- A restore needs the records marked `mustStayLive` on its references live (a purchase's supplier
  or vendor — what is owed shows only there), else a 409 `record_restore_conflict`; any other record
  keeps naming a deleted one.
- Clinical and financial tables are never purged (`APP_RECORD_KEPT_TABLES`, G2-4); the
  deleted-record purge erases only `APP_RECORD_TABLES`.
- Every `GET /app/…/exports` spends `EXPORT_AUTHED_RATE_LIMIT` (5 per 5 minutes per organization
  and actor), takes one of the organization's two export slots (`app-export-gate.ts`, a 429
  `export_busy` with `Retry-After` when both are taken) and stages a fail-closed
  `app.<resource>.export` audit row — who, the filters, the row count, never a row (B1-3, D-4); a
  patient export with the medical cells needs a strong step-up. A clinical table's controller sets
  `auditReads`: each list page and record read stages an `app.<resource>.list` / `.read` row with
  its count, filters and the signed file links it handed out (G2-3).

## Sub-domains

| Sub-domain | Tables | Routes |
| --- | --- | --- |
| [branches](sub-domains/branches/branches.overview.md) | `app.branches`; nested `app.branch_members`, `app.branch_rooms`, `app.branch_machines`, `app.branch_holidays` | `/app/branches`, `/app/branches/my`, `/app/branches/{branch_id}`, `/app/branches/{branch_id}/{members,rooms,machines,holidays}…` |
| [memberships](sub-domains/memberships/memberships.overview.md) | reads `tenancy.memberships` (the team picker and member directory) and `tenancy.roles` (the role directory); nested `app.membership_preferences`, `app.membership_preference_branches`, `app.membership_saved_views` | `/app/memberships`, `/app/roles`, `/app/memberships/me/{preferences,saved-views…}` |
| [offerings](sub-domains/offerings/offerings.overview.md) | `app.offerings`; nested `app.offering_groups`, `app.offers` | `/app/offerings…`, `/app/offering-groups…`, `/app/offers…` |
| [contacts](sub-domains/contacts/contacts.overview.md) | `app.contacts`, `app.contact_phones`; nested `app.contact_members`, `app.contact_activities`, `app.contact_message_templates` | `/app/contacts…`, `/app/contacts/{contact_id}/{members,activities…}`, `/app/contact-message-templates…` |
| [leads](sub-domains/leads/leads.overview.md) | `app.leads`, `app.lead_involved_memberships` | `/app/leads…` |
| [appointments](sub-domains/appointments/appointments.overview.md) | `app.appointments` (the visit merged in) | `/app/appointments…` |
| [patients](sub-domains/patients/patients.overview.md) | `app.patients`; nested `app.patient_clinical_notes`, `app.patient_prescriptions`, `app.prescription_kits`, `app.patient_diagnoses`, `app.patient_images`, `app.patient_reports`, `app.patient_treatments`, `app.patient_check_ins`, `app.patient_reviews`, `app.patient_feedback_actions`, `app.patient_offerings`, `app.patient_offering_suggestions` | `/app/patients…`, `/app/patients/{patient_id}/{clinical-notes,prescriptions,images,reports,treatments,check-ins,reviews,offerings,offering-suggestions}…`, `/app/patient-prescriptions`, `/app/patient-treatments`, `/app/prescription-kits…`, `/app/patient-diagnoses…` |
| [billing](sub-domains/billing/billing.overview.md) | nested `app.invoices`, `app.invoice_items`, `app.invoice_members`, `app.invoice_credit_notes`, `app.payments`, `app.payment_edits`, `app.pending_credits`, `app.day_closes`, `app.day_close_events`; the day auto-close worker (WC-39) | `/app/invoices…`, `/app/invoices/{invoice_id}/credit-notes…`, `/app/invoice-credit-notes`, `/app/payments…`, `/app/pending-credits…`, `/app/day-closes…` |
| [stock](sub-domains/stock/stock.overview.md) | nested `app.stock_items`, `app.stock_item_movements`, `app.stock_counts`, `app.stock_count_lines`, `app.stock_purchases`, `app.stock_purchase_items`, `app.stock_vendors` | `/app/stock-items…`, `/app/stock-items/{stock_item_id}/movements…`, `/app/stock-item-movements`, `/app/stock-counts…`, `/app/stock-purchases…`, `/app/stock-vendors…` |
| [medical](sub-domains/medical/medical.overview.md) | nested `app.manufacturers`, `app.suppliers`, `app.supplier_manufacturers`, `app.supplier_credits`, `app.medicines`, `app.medicine_batches`, `app.medicine_supplier_prices`, `app.medical_purchase_orders`, `app.medical_purchase_order_items`, `app.medical_reps`, `app.medical_rep_manufacturers`, `app.medical_rep_visits`, `app.medical_sales`, `app.medical_sale_returns`, `app.medical_sale_return_items` | `/app/manufacturers…`, `/app/suppliers…` (credits under `/app/suppliers/{supplier_id}/credits…`), `/app/supplier-credits`, `/app/medicines…`, `/app/medical-purchase-orders…`, `/app/medical-reps…`, `/app/medical-reps/{medical_rep_id}/visits…`, `/app/medical-sales…`, `/app/medical-payments…` |
| [tasks](sub-domains/tasks/tasks.overview.md) | `app.tasks`, `app.task_owner_changes`; nested `app.task_rule_settings`; the rules worker (`task-rules-sweep` → `task-rules`) | `/app/tasks…`, `/app/task-rule-settings` |
| [onboarding-setup](sub-domains/onboarding-setup/onboarding-setup.overview.md) | none of its own — reads `app.branches`, `app.offerings`, `app.appointments` and the team through `MembershipService`; stores progress in `tenancy.organization_settings` through `OrganizationSettingsService` | `/app/onboarding-setup`, `/app/onboarding-setup/complete` |

## Patterns used

- [tenant-isolation](../../PATTERNS.md#tenant-isolation)
- [rls-context](../../PATTERNS.md#rls-context)
- [audit-emission](../../PATTERNS.md#audit-emission)
- [soft-delete](../../PATTERNS.md#soft-delete)

## Cross-domain flows

- [organization-switch-and-capability-discovery-flow](../../FLOWS.md#organization-switch-and-capability-discovery-flow) — the active organization (the `org` claim) scopes every app route.
- Reads tenancy through `OrganizationService`, `MembershipService` and `MemberRoleService` only (never their repositories).
- [unpaid-clinic-read-only-flow](../../FLOWS.md#unpaid-clinic-read-only-flow) — every app write is
  refused for a read-only clinic (billing's plan access, through the `planAccess` port).
- [clinic-setup-flow](../../FLOWS.md#clinic-setup-flow) — a new clinic's setup drawer, its first branch
  (made the main branch) and going live (feat-clinic-setup); end to end in
  `__tests__/e2e/flow-clinic-goes-live`.
- The launch's three key flows (PRD 3.2) run end to end in `__tests__/e2e/`: an enquiry becomes a
  patient (`flow-enquiry-to-patient`), visit → prescription → sale → payment
  (`flow-visit-to-payment`), treatment plan and feedback (`flow-plan-and-feedback`); the daily
  record purge (WC-46) has its own suite (`__tests__/integration/app-record-purge`).
