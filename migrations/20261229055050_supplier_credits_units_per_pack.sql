-- Migration: supplier_credits_units_per_pack
-- Created: 2026-12-29T05:50:50.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-medicine-stock-returns (bugs 6 and 10): a supplier credit keeps how many units made a pack (MS12), so
-- its quantity reads as packs and loose units whatever the medicine sells later, and what a pack cost
-- (`pack_rate`, MS18), so its amount is the units' share of it, rounded once.
--
-- - A credit already there gets its medicine's units of today, or 1 where its rate is the batch's whole
--   pack rate (the medicine sold whole packs then) — read before the next migration changes the
--   batches' rates. It gets no pack rate: its amount stays quantity × rate.
-- - The previous release keeps inserting credits without either while this deploys, and after a rollback:
--   a trigger fills the units from the medicine, and the amount check reads its shape. Temporary —
--   dropped with the other previous-release triggers (docs/reference/data/migrations.md).
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the fill runs
-- between NO FORCE and FORCE, in one transaction; the tables are taken in the order a return takes them.

ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicines NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.supplier_credits NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE app.supplier_credits
  ADD COLUMN IF NOT EXISTS units_per_pack SMALLINT,
  ADD COLUMN IF NOT EXISTS pack_rate NUMERIC(12, 2);
--> statement-breakpoint

UPDATE app.supplier_credits AS credit
SET units_per_pack = CASE
    WHEN batch.purchase_rate > 0 AND credit.rate = batch.purchase_rate THEN 1
    ELSE medicine.units_per_pack
  END
FROM app.medicines AS medicine, app.medicine_batches AS batch
WHERE medicine.id = credit.medicine_id
  AND medicine.organization_id = credit.organization_id
  AND batch.id = credit.medicine_batch_id
  AND batch.organization_id = credit.organization_id
  AND credit.units_per_pack IS NULL;
--> statement-breakpoint

ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.supplier_credits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE app.supplier_credits
  DROP CONSTRAINT IF EXISTS chk_supplier_credits_units_per_pack,
  DROP CONSTRAINT IF EXISTS chk_supplier_credits_pack_rate,
  DROP CONSTRAINT IF EXISTS chk_supplier_credits_amount;
--> statement-breakpoint
ALTER TABLE app.supplier_credits
  ADD CONSTRAINT chk_supplier_credits_units_per_pack
  CHECK (units_per_pack >= 1 AND units_per_pack <= 1000) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.supplier_credits
  ADD CONSTRAINT chk_supplier_credits_pack_rate
  CHECK (pack_rate > 0 AND units_per_pack IS NOT NULL OR pack_rate IS NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.supplier_credits
  ADD CONSTRAINT chk_supplier_credits_amount
  CHECK (
    amount = CASE
      WHEN pack_rate IS NULL THEN quantity * rate
      ELSE round(quantity * pack_rate / units_per_pack, 2)
    END
  ) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.supplier_credits VALIDATE CONSTRAINT chk_supplier_credits_units_per_pack;
--> statement-breakpoint
ALTER TABLE app.supplier_credits VALIDATE CONSTRAINT chk_supplier_credits_pack_rate;
--> statement-breakpoint
ALTER TABLE app.supplier_credits VALIDATE CONSTRAINT chk_supplier_credits_amount;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.fn_supplier_credits_units_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  IF NEW.units_per_pack IS NULL THEN
    SELECT medicine.units_per_pack INTO NEW.units_per_pack
    FROM app.medicines AS medicine
    WHERE medicine.id = NEW.medicine_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_supplier_credits_units_for_previous_release ON app.supplier_credits;
--> statement-breakpoint
CREATE TRIGGER trg_supplier_credits_units_for_previous_release
BEFORE INSERT ON app.supplier_credits
FOR EACH ROW EXECUTE FUNCTION app.fn_supplier_credits_units_for_previous_release();
