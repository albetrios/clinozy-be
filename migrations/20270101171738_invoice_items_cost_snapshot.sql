-- Migration: invoice_items_cost_snapshot
-- Created: 2027-01-01T17:17:38.056Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 207, RC16): a medicine sale's margin was worked out
-- again from today's batch rate and units per pack, so buying the batch again, editing its rate or
-- changing the pack size moved old sales. A medicine line now keeps its cost when sold:
-- `purchase_rate` (the batch's pack rate) and `units_per_pack` (the medicine's) — the medical sale
-- writes them in its own transaction, while the batches it drew are locked.
--
-- - Nullable columns, no default: an offering line keeps them null, and the previous release (which
--   never writes them) keeps working during the deploy; readers fall back to today's values for a
--   medicine line without them (`units_per_pack` null). No NOT NULL-style check: it would refuse the
--   previous release's writes during the deploy and after a rollback.
-- - The check is added NOT VALID; 20270101171739_validate_invoice_items_cost_snapshot.sql validates it.
-- - A medicine line the previous release inserts from here on takes its cost from a trigger
--   (20270101171740_invoice_items_cost_for_previous_release.sql).
-- - Old medicine lines are filled by 20270101171741_invoice_items_cost_snapshot_fill.sql, in batches
--   outside this file's transaction — so this file holds its lock on app.invoice_items (ACCESS
--   EXCLUSIVE, for the ADD COLUMN and the check) for a catalog change only, and reads no row.
--
-- Metadata-only and idempotent: a re-run changes nothing.

ALTER TABLE app.invoice_items
  ADD COLUMN IF NOT EXISTS purchase_rate NUMERIC(12, 2) NULL,
  ADD COLUMN IF NOT EXISTS units_per_pack SMALLINT NULL;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.invoice_items'::regclass
      AND conname = 'chk_invoice_items_cost'
  ) THEN
    ALTER TABLE app.invoice_items
      ADD CONSTRAINT chk_invoice_items_cost
      CHECK (
        (purchase_rate IS NULL OR (purchase_rate >= 0 AND medicine_id IS NOT NULL))
        AND (units_per_pack IS NULL OR (units_per_pack >= 1 AND medicine_id IS NOT NULL))
      ) NOT VALID;
  END IF;
END;
$$;
