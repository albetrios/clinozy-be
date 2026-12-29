-- Migration: repair_stock_in_deleted_medicines
-- Created: 2026-12-29T09:15:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-five-edge-cases (bug 55): packs that came back or arrived for a deleted medicine were added to
-- it and showed in no list. A medicine is deleted only at zero stock, so stock in a deleted one came after.
--
-- 1. Goods received for a deleted medicine sold loose were counted as packs, not as its units: each such
--    line adds the units it is short of (packs × (units per pack − 1)). A batch that would pass 9999
--    packs (the most one holds) keeps its count and is reported with a NOTICE.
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

DO $$
DECLARE
  finding RECORD;
BEGIN
  -- Read before the update, by its own sum: what it will leave as it is
  FOR finding IN
    SELECT medicine.public_id
    FROM (
      SELECT short_batch_id, sum(packs * (per_pack - 1)) AS units_short, 9999 * max(per_pack) AS units_most
      FROM (
        SELECT medicine_batch_id AS short_batch_id, medicine_id, medical_purchase_order_id,
               COALESCE(received_quantity, quantity) + COALESCE(received_free_quantity, free_quantity) AS packs
        FROM app.medical_purchase_order_items
        WHERE is_received AND medicine_batch_id IS NOT NULL
      ) AS lines
      JOIN (
        SELECT id AS medical_purchase_order_id, received_at FROM app.medical_purchase_orders
      ) AS purchases USING (medical_purchase_order_id)
      JOIN (
        SELECT id AS medicine_id, deleted_at AS medicine_deleted_at, units_per_pack AS per_pack
        FROM app.medicines
        WHERE deleted_at IS NOT NULL AND quantity > 0 AND units_per_pack > 1
      ) AS gone USING (medicine_id)
      WHERE received_at > medicine_deleted_at
      GROUP BY short_batch_id
    ) AS short
    JOIN app.medicine_batches AS batch ON batch.id = short.short_batch_id
    JOIN app.medicines AS medicine ON medicine.id = batch.medicine_id
    WHERE batch.quantity + short.units_short > short.units_most
    ORDER BY medicine.public_id
  LOOP
    RAISE NOTICE 'left for a person: % counts a delivery in packs, not units', finding.public_id;
  END LOOP;
END $$;
--> statement-breakpoint

UPDATE app.medicine_batches
SET quantity = quantity + units_short, updated_at = GREATEST(now(), created_at)
FROM (
  SELECT short_batch_id, sum(packs * (per_pack - 1)) AS units_short, 9999 * max(per_pack) AS units_most
  FROM (
    SELECT medicine_batch_id AS short_batch_id, medicine_id, medical_purchase_order_id,
           COALESCE(received_quantity, quantity) + COALESCE(received_free_quantity, free_quantity) AS packs
    FROM app.medical_purchase_order_items
    WHERE is_received AND medicine_batch_id IS NOT NULL
  ) AS lines
  JOIN (
    SELECT id AS medical_purchase_order_id, received_at FROM app.medical_purchase_orders
  ) AS purchases USING (medical_purchase_order_id)
  JOIN (
    SELECT id AS medicine_id, deleted_at AS medicine_deleted_at, units_per_pack AS per_pack
    FROM app.medicines
    WHERE deleted_at IS NOT NULL AND quantity > 0 AND units_per_pack > 1
  ) AS gone USING (medicine_id)
  WHERE received_at > medicine_deleted_at
  GROUP BY short_batch_id
) AS short
WHERE id = short_batch_id AND quantity + units_short <= units_most;
--> statement-breakpoint

UPDATE app.medicines
SET quantity = units_held, updated_at = GREATEST(now(), created_at)
FROM (
  SELECT medicine_id AS held_medicine_id, sum(quantity) AS units_held
  FROM app.medicine_batches
  GROUP BY medicine_id
) AS held
WHERE id = held_medicine_id
  AND deleted_at IS NOT NULL
  AND quantity > 0
  AND units_per_pack > 1
  AND quantity <> units_held;
--> statement-breakpoint

UPDATE app.medicines
SET name = CASE
      WHEN name_taken THEN left(name, 108) || ' (old ' || upper(right(public_id, 4)) || ')'
      ELSE name
    END,
    deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), created_at)
FROM (
  SELECT stocked_id, place > 1 OR is_live IS NOT NULL AS name_taken
  FROM (
    SELECT id AS stocked_id, organization_id, lower(name) AS name_key,
           row_number() OVER (PARTITION BY organization_id, lower(name) ORDER BY id DESC) AS place
    FROM app.medicines
    WHERE deleted_at IS NOT NULL AND quantity > 0
  ) AS gone
  LEFT JOIN (
    SELECT organization_id, lower(name) AS name_key, true AS is_live
    FROM app.medicines
    WHERE deleted_at IS NULL
  ) AS live USING (organization_id, name_key)
) AS stocked
WHERE id = stocked_id;
--> statement-breakpoint

ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items FORCE ROW LEVEL SECURITY;
