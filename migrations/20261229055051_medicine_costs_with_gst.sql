-- Migration: medicine_costs_with_gst
-- Created: 2026-12-29T05:50:51.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-medicine-stock-returns (bug 7, MS7): a batch's purchase rate and a supplier's price hold what a
-- pack cost, GST included.
--
-- 1. Rates saved without the GST that came on top (MS13): a batch by its last received line, a
--    supplier's price by the supplier's last received line of the medicine. A line has its GST on top
--    when it says so, or when it is the extra of a line that does — the same medicine, order and rate
--    (bug 8 saved extras as inclusive). Only a rate that still is that line's bare rate changes: one
--    changed by hand since stays. A quick medicine whose line has not come (the order waits, or
--    came without it) has its price from that line. Past credits and received orders stay as they are (MS4).
--    Each changed medicine's updated_at moves, so a form opened before this refuses its save
--    (record_changed) instead of putting the bare rate back.
-- 2. The previous release keeps writing while this deploys, and again after a rollback (MS14): a trigger
--    adds the GST to the bare rate it writes, by the same rule. This release writes the cost itself and says
--    so (`app.medicine_costs_with_gst`), and the trigger then leaves its writes alone. Temporary — dropped with the other previous-release triggers
--    (docs/reference/data/migrations.md → "Previous-release write compatibility").
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the data
-- statements run between NO FORCE and FORCE, in one transaction; the tables are taken in the order a
-- receipt takes them, and the medicine store waits until it commits.

ALTER TABLE app.medical_purchase_orders NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicines NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_supplier_prices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 1a. Batches
WITH received AS (
  SELECT DISTINCT ON (item.medicine_batch_id)
    item.medicine_batch_id,
    item.organization_id,
    item.rate,
    item.gst_percent,
    NOT item.is_gst_inclusive OR EXISTS (
      SELECT 1
      FROM app.medical_purchase_order_items AS ordered
      WHERE ordered.medical_purchase_order_id = item.medical_purchase_order_id
        AND ordered.medicine_id = item.medicine_id
        AND ordered.rate = item.rate
        AND NOT ordered.is_gst_inclusive
    ) AS is_on_top
  FROM app.medical_purchase_order_items AS item
  JOIN app.medical_purchase_orders AS purchase_order
    ON purchase_order.id = item.medical_purchase_order_id
    AND purchase_order.organization_id = item.organization_id
  WHERE item.is_received IS TRUE
    AND item.medicine_batch_id IS NOT NULL
  ORDER BY item.medicine_batch_id, purchase_order.received_at DESC NULLS LAST, item.line_number DESC
),
corrected AS (
  UPDATE app.medicine_batches AS batch
  SET purchase_rate = round(received.rate * (100 + received.gst_percent) / 100, 2),
      updated_at = GREATEST(now(), batch.created_at)
  FROM received
  WHERE batch.id = received.medicine_batch_id
    AND batch.organization_id = received.organization_id
    AND received.is_on_top
    AND received.gst_percent > 0
    AND batch.purchase_rate = received.rate
  RETURNING batch.medicine_id
)
UPDATE app.medicines AS medicine
SET updated_at = GREATEST(now(), medicine.created_at)
WHERE medicine.id IN (SELECT corrected.medicine_id FROM corrected);
--> statement-breakpoint

-- 1b. Supplier prices
WITH received AS (
  SELECT DISTINCT ON (purchase_order.supplier_id, item.medicine_id)
    purchase_order.supplier_id,
    item.medicine_id,
    item.organization_id,
    item.rate,
    item.gst_percent,
    NOT item.is_gst_inclusive OR EXISTS (
      SELECT 1
      FROM app.medical_purchase_order_items AS ordered
      WHERE ordered.medical_purchase_order_id = item.medical_purchase_order_id
        AND ordered.medicine_id = item.medicine_id
        AND ordered.rate = item.rate
        AND NOT ordered.is_gst_inclusive
    ) AS is_on_top
  FROM app.medical_purchase_order_items AS item
  JOIN app.medical_purchase_orders AS purchase_order
    ON purchase_order.id = item.medical_purchase_order_id
    AND purchase_order.organization_id = item.organization_id
  WHERE item.is_received IS TRUE
  ORDER BY
    purchase_order.supplier_id,
    item.medicine_id,
    purchase_order.received_at DESC NULLS LAST,
    item.line_number DESC
),
corrected AS (
  UPDATE app.medicine_supplier_prices AS price
  SET rate = round(received.rate * (100 + received.gst_percent) / 100, 2),
      updated_at = GREATEST(now(), price.created_at)
  FROM received
  WHERE price.supplier_id = received.supplier_id
    AND price.medicine_id = received.medicine_id
    AND price.organization_id = received.organization_id
    AND received.is_on_top
    AND received.gst_percent > 0
    AND price.rate = received.rate
  RETURNING price.medicine_id
)
UPDATE app.medicines AS medicine
SET updated_at = GREATEST(now(), medicine.created_at)
WHERE medicine.id IN (SELECT corrected.medicine_id FROM corrected);
--> statement-breakpoint

-- 1c. The price a quick medicine got from an order not yet received
WITH typed AS (
  SELECT DISTINCT ON (purchase_order.supplier_id, item.medicine_id)
    purchase_order.supplier_id,
    item.medicine_id,
    item.organization_id,
    item.rate,
    item.gst_percent
  FROM app.medical_purchase_order_items AS item
  JOIN app.medical_purchase_orders AS purchase_order
    ON purchase_order.id = item.medical_purchase_order_id
    AND purchase_order.organization_id = item.organization_id
  -- The line the price came from: an edited order's lines are new rows, so the first is not proof
  JOIN app.medicine_supplier_prices AS price
    ON price.supplier_id = purchase_order.supplier_id
    AND price.medicine_id = item.medicine_id
    AND price.organization_id = item.organization_id
    AND price.rate = item.rate
  WHERE item.is_received IS NOT TRUE
    AND NOT item.is_gst_inclusive
  ORDER BY purchase_order.supplier_id, item.medicine_id, item.id
),
corrected AS (
  UPDATE app.medicine_supplier_prices AS price
  SET rate = round(typed.rate * (100 + typed.gst_percent) / 100, 2),
      updated_at = GREATEST(now(), price.created_at)
  FROM typed, app.medicines AS medicine
  WHERE price.supplier_id = typed.supplier_id
    AND price.medicine_id = typed.medicine_id
    AND price.organization_id = typed.organization_id
    AND medicine.id = price.medicine_id
    AND medicine.is_quick
    AND price.created_at = medicine.created_at
    AND price.updated_at = price.created_at
    AND typed.gst_percent > 0
    AND price.rate = typed.rate
  RETURNING price.medicine_id
)
UPDATE app.medicines AS medicine
SET updated_at = GREATEST(now(), medicine.created_at)
WHERE medicine.id IN (SELECT corrected.medicine_id FROM corrected);
--> statement-breakpoint

ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_supplier_prices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 2. The previous release's writes
CREATE OR REPLACE FUNCTION app.fn_medicine_costs_with_gst_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
DECLARE
  pack_cost numeric(12, 2);
  order_supplier_id bigint;
BEGIN
  IF NEW.gst_percent = 0
    OR current_setting('app.medicine_costs_with_gst', true) IS NOT DISTINCT FROM 'on' THEN
    RETURN NULL;
  END IF;
  -- The previous release saves an extra as inclusive: it is on top when the ordered line of it is
  IF NEW.is_gst_inclusive AND NOT EXISTS (
    SELECT 1
    FROM app.medical_purchase_order_items AS ordered
    WHERE ordered.medical_purchase_order_id = NEW.medical_purchase_order_id
      AND ordered.medicine_id = NEW.medicine_id
      AND ordered.rate = NEW.rate
      AND NOT ordered.is_gst_inclusive
  ) THEN
    RETURN NULL;
  END IF;
  pack_cost := round(NEW.rate * (100 + NEW.gst_percent) / 100, 2);
  SELECT purchase_order.supplier_id INTO order_supplier_id
  FROM app.medical_purchase_orders AS purchase_order
  WHERE purchase_order.id = NEW.medical_purchase_order_id;

  IF TG_OP = 'INSERT' THEN
    -- "Add as typed": the medicine and its price were made in this transaction
    UPDATE app.medicine_supplier_prices AS price
    SET rate = pack_cost
    FROM app.medicines AS medicine
    WHERE price.medicine_id = NEW.medicine_id
      AND price.supplier_id = order_supplier_id
      AND price.created_at = now()
      AND price.rate = NEW.rate
      AND medicine.id = price.medicine_id
      AND medicine.is_quick;
    RETURN NULL;
  END IF;

  IF NEW.is_received IS TRUE AND NEW.medicine_batch_id IS NOT NULL THEN
    UPDATE app.medicine_batches AS batch
    SET purchase_rate = pack_cost
    WHERE batch.id = NEW.medicine_batch_id
      AND batch.purchase_rate = NEW.rate;
    UPDATE app.medicine_supplier_prices AS price
    SET rate = pack_cost
    WHERE price.medicine_id = NEW.medicine_id
      AND price.supplier_id = order_supplier_id
      AND price.rate = NEW.rate;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_medical_purchase_order_items_costs_for_previous_release
  ON app.medical_purchase_order_items;
--> statement-breakpoint
CREATE TRIGGER trg_medical_purchase_order_items_costs_for_previous_release
AFTER INSERT OR UPDATE OF medicine_batch_id ON app.medical_purchase_order_items
FOR EACH ROW EXECUTE FUNCTION app.fn_medicine_costs_with_gst_for_previous_release();
