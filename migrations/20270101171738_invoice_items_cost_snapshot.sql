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
--   medicine line without them (`units_per_pack` null).
-- - Old medicine lines are filled with today's values (RC16): nothing shown moves at deploy, and no
--   money column is touched (RC5). The cost at the real sale time cannot be recovered.
-- - The check is added NOT VALID; 20270101171739_validate_invoice_items_cost_snapshot.sql validates it.
-- - The tables are FORCE RLS and the migrator is RLS-subject: the fill runs between NO FORCE and
--   FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.
--
-- A re-run changes nothing: only medicine lines still without `units_per_pack` are filled.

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
--> statement-breakpoint

ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicines NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE app.invoice_items AS item
SET
  purchase_rate = (
    SELECT batch.purchase_rate FROM app.medicine_batches AS batch
    WHERE batch.id = item.medicine_batch_id
  ),
  units_per_pack = medicine.units_per_pack
FROM app.medicines AS medicine
WHERE medicine.id = item.medicine_id
  AND item.units_per_pack IS NULL;
--> statement-breakpoint

ALTER TABLE app.invoice_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
