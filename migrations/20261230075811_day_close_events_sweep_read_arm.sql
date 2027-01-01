-- Migration: day_close_events_sweep_read_arm
-- Created: 2026-12-30T07:58:11.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-day-close-and-bill-form (bug 81, routes-final § 1 rev 2, DC14): the auto-close sweep leaves a
-- day reopened in the last 24 hours alone, and its probe runs across organizations under
-- `app.global_retention_cleanup` — the read arm `app.day_closes` and `app.payments` already have for it
-- (bound to the maintenance role, 20261005170000_bind_bypass_arms_to_maintenance_role). The events
-- get the same arm in USING only: WITH CHECK stays the organization's, so no row is written into
-- another organization through it. Like the arms of the other two, it lets the maintenance role see
-- every organization's rows while the flag is set; the sweep only reads through it (DC14). Pinned by
-- rls-table-scope-map.db.unit.test.ts. A re-run changes nothing.

ALTER POLICY "day_close_events_tenant_isolation" ON "app"."day_close_events"
  USING ("app"."day_close_events"."organization_id" = (
            SELECT id FROM tenancy.organizations
            WHERE public_id = current_setting('app.current_organization_public_id', true)
          )
          OR ((SELECT current_setting('app.global_retention_cleanup', true)) = 'true' AND (SELECT current_user) = 'clinozy_be_maintenance'));
