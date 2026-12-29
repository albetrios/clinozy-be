-- Migration: supplier_credits_units_per_pack
-- Created: 2026-12-29T05:50:50.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-medicine-stock-returns (bug 10, MS12): a supplier credit keeps how many units made a pack, so its
-- quantity reads as packs and loose units whatever the medicine sells later. A credit already there gets
-- its medicine's of today, or 1 where its rate is the batch's whole pack rate (the medicine sold whole
-- packs then) — read before the next migration changes the batches' rates. The previous release leaves
-- the column NULL, and a read then takes the medicine's.
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the fill runs
-- between NO FORCE and FORCE, in one transaction.

ALTER TABLE app.supplier_credits
  ADD COLUMN IF NOT EXISTS units_per_pack INTEGER;
--> statement-breakpoint
ALTER TABLE app.supplier_credits
  DROP CONSTRAINT IF EXISTS chk_supplier_credits_units_per_pack;
--> statement-breakpoint
ALTER TABLE app.supplier_credits
  ADD CONSTRAINT chk_supplier_credits_units_per_pack CHECK (units_per_pack > 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.supplier_credits
  VALIDATE CONSTRAINT chk_supplier_credits_units_per_pack;
--> statement-breakpoint

ALTER TABLE app.medicines NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.supplier_credits NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE app.supplier_credits AS credit
SET units_per_pack = CASE
    WHEN batch.purchase_rate > 0 AND credit.rate = batch.purchase_rate THEN 1
    ELSE medicine.units_per_pack
  END
FROM app.medicines AS medicine, app.medicine_batches AS batch
WHERE medicine.id = credit.medicine_id
  AND batch.id = credit.medicine_batch_id
  AND credit.units_per_pack IS NULL;
--> statement-breakpoint

ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.supplier_credits FORCE ROW LEVEL SECURITY;
