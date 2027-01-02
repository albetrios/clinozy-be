-- Migration: invoice_items_cost_for_previous_release
-- Created: 2027-01-01T17:17:40.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 207, RC16): the previous release keeps inserting
-- medicine lines without their cost (`purchase_rate`, `units_per_pack`) while this deploys, and after
-- a rollback. The fill (20270101171741_invoice_items_cost_snapshot_fill.sql, next) cannot see a line
-- written after it, so such a line would read today's batch rate and pack size for good. A trigger
-- fills it when it is inserted, from its batch and its medicine — the values the medical sale freezes
-- itself.
--
-- - It fires only on an insert of a medicine line with `units_per_pack` null, so never on a line
--   written with its cost, and never on an update. This release's sale inserts its lines and then
--   freezes their cost in the same transaction, with the batches it drew locked: the trigger fills
--   the same values first, and the freeze writes them again.
-- - SECURITY INVOKER, inside the writer's organization context: row-level security applies to what
--   it reads; no policy or FORCE ROW LEVEL SECURITY changes. CREATE TRIGGER takes a SHARE ROW
--   EXCLUSIVE lock on app.invoice_items (blocking its writes, not its reads) until the file commits.
-- - Created before the fill, so no line falls between the two.
-- - Temporary — dropped with the other previous-release triggers (docs/reference/data/migrations.md).
--
-- A re-run replaces the function and the trigger with the same ones.

CREATE OR REPLACE FUNCTION app.fn_invoice_items_cost_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  IF NEW.medicine_id IS NOT NULL AND NEW.units_per_pack IS NULL THEN
    SELECT medicine.units_per_pack INTO NEW.units_per_pack
    FROM app.medicines AS medicine
    WHERE medicine.id = NEW.medicine_id;
    SELECT stock_batch.purchase_rate INTO NEW.purchase_rate
    FROM app.medicine_batches AS stock_batch
    WHERE stock_batch.id = NEW.medicine_batch_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_invoice_items_cost_for_previous_release() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_invoice_items_cost_for_previous_release ON app.invoice_items;
--> statement-breakpoint
CREATE TRIGGER trg_invoice_items_cost_for_previous_release
BEFORE INSERT ON app.invoice_items
FOR EACH ROW
WHEN (NEW.medicine_id IS NOT NULL AND NEW.units_per_pack IS NULL)
EXECUTE FUNCTION app.fn_invoice_items_cost_for_previous_release();
