-- Migration: validate_invoice_items_cost_snapshot
-- Created: 2027-01-01T17:17:39.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 207, RC16): validates the check
-- 20270101171738_invoice_items_cost_snapshot.sql added NOT VALID. One read of the table, in a
-- transaction of its own: VALIDATE takes SHARE UPDATE EXCLUSIVE, so lines are read and written
-- meanwhile. It cannot fail on old rows: they are still empty here (the fill,
-- 20270101171741_invoice_items_cost_snapshot_fill.sql, runs later), and the new release and the
-- previous-release trigger (20270101171740) write only a medicine line's own batch rate (never
-- negative) and units per pack (at least 1).
--
-- A re-run, or a database where it is validated already, changes nothing.

ALTER TABLE app.invoice_items
  VALIDATE CONSTRAINT chk_invoice_items_cost;
