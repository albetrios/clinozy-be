-- Migration: repair_stock_in_deleted_medicines
-- Created: 2026-12-29T06:53:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-five-edge-cases (bug 55): packs that came back or arrived for a deleted medicine were added to
-- it and showed in no list. A medicine is deleted only at zero stock, so stock in a deleted one came after.
--
-- 1. Goods received for a deleted medicine sold loose were counted as packs, not as its units: each such
--    line adds the units it is short of (packs × (units per pack − 1)). A batch that would pass 9999
--    (the most one holds) is left as it is.
-- 2. A deleted medicine that holds stock comes back to the list — as "Name (old A1B2)" when another one has
--    the name; two medicines are never merged.
--
-- A re-run changes nothing: both read deleted medicines with stock, and the second leaves none. The tables
-- are FORCE RLS and the migrator is RLS-subject: the statements run between NO FORCE and FORCE, one
-- transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE app.medicines NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_orders NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE app.medicine_batches AS batch
SET quantity = batch.quantity + short.units, updated_at = GREATEST(now(), batch.created_at)
FROM (
  SELECT item.medicine_batch_id AS batch_id,
    sum((COALESCE(item.received_quantity, item.quantity)
      + COALESCE(item.received_free_quantity, item.free_quantity)) * (medicine.units_per_pack - 1)) AS units
  FROM app.medical_purchase_order_items AS item
  JOIN app.medical_purchase_orders AS purchase ON purchase.id = item.medical_purchase_order_id
  JOIN app.medicines AS medicine ON medicine.id = item.medicine_id
  WHERE item.is_received
    AND item.medicine_batch_id IS NOT NULL
    AND purchase.received_at > medicine.deleted_at
    AND medicine.units_per_pack > 1
    AND medicine.quantity > 0
  GROUP BY item.medicine_batch_id
) AS short
WHERE batch.id = short.batch_id AND batch.quantity + short.units <= 9999;
--> statement-breakpoint

UPDATE app.medicines AS medicine
SET quantity = held.quantity, updated_at = GREATEST(now(), medicine.created_at)
FROM (
  SELECT batch.medicine_id, sum(batch.quantity) AS quantity
  FROM app.medicine_batches AS batch
  GROUP BY batch.medicine_id
) AS held
WHERE held.medicine_id = medicine.id
  AND medicine.deleted_at IS NOT NULL
  AND medicine.quantity > 0
  AND medicine.units_per_pack > 1
  AND medicine.quantity <> held.quantity;
--> statement-breakpoint

UPDATE app.medicines AS medicine
SET name = CASE
      WHEN stocked.name_taken THEN left(medicine.name, 108) || ' (old ' || upper(right(medicine.public_id, 4)) || ')'
      ELSE medicine.name
    END,
    deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), medicine.created_at)
FROM (
  SELECT gone.id,
    row_number() OVER (PARTITION BY gone.organization_id, lower(gone.name) ORDER BY gone.id DESC) > 1
    OR EXISTS (
      SELECT 1 FROM app.medicines AS namesake
      WHERE namesake.organization_id = gone.organization_id
        AND lower(namesake.name) = lower(gone.name) AND namesake.deleted_at IS NULL
    ) AS name_taken
  FROM app.medicines AS gone
  WHERE gone.deleted_at IS NOT NULL AND gone.quantity > 0
) AS stocked
WHERE stocked.id = medicine.id;
--> statement-breakpoint

ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items FORCE ROW LEVEL SECURITY;
