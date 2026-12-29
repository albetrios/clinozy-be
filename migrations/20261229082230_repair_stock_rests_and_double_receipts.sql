-- Migration: repair_stock_rests_and_double_receipts
-- Created: 2026-12-29T08:22:30.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-eight-edge-cases (bugs 59, 60): the clinic stock those bugs left wrong. Only what the
-- movements prove is changed; a re-run changes nothing.
--
-- 1. Bug 59 — the undo of a deleted purchase received every line again, also one reverted by hand
--    before the delete. What is rightly there is the least any delete before an undo took back; the last
--    undo's receipts beyond that are reverted now, as "Logged by mistake" with a note — unless the item
--    was counted since, the extra was taken out by hand, or less is left than it added.
-- 2. Bug 60 — an amount in the item's measure was kept as a part of a unit with three decimals (10 g of
--    a 30 g tube: 0.333). Since the item was last known for sure (a count, or a balance of whole or
--    quarter units), each amount that is exactly how a whole, half or tenth of its measure was rounded
--    gets its exact part back, and the balances after it follow. An item stays as it is when its
--    movements do not add up to its balance, one of them is a three-decimal amount nothing explains (a
--    rest written off by hand), or a balance would go below zero. A tenth is read only on an item never
--    edited: its size may have been another one.
--
-- The tables are FORCE RLS and the migrator is RLS-subject: the statements run between NO FORCE and
-- FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak. The purchases are
-- locked before the items, as the delete of a purchase does.

ALTER TABLE app.stock_purchases NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_item_movements NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_counts NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_count_lines NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

WITH arrival AS (
  -- Each time a live purchase was received: when it was saved, then once per undo
  SELECT times.stock_purchase_id, times.created_at,
    lag(times.created_at) OVER (PARTITION BY times.stock_purchase_id ORDER BY times.created_at) AS previous_at
  FROM (
    SELECT DISTINCT movement.stock_purchase_id, movement.created_at
    FROM app.stock_item_movements AS movement
    JOIN app.stock_purchases AS purchase ON purchase.id = movement.stock_purchase_id
    WHERE movement.type = 'received' AND purchase.deleted_at IS NULL
  ) AS times
),
counted AS (
  -- When an item was last counted: an adjust, or a stock check that found what the system had
  SELECT times.stock_item_id, max(times.counted_at) AS counted_at
  FROM (
    SELECT movement.stock_item_id, movement.created_at AS counted_at
    FROM app.stock_item_movements AS movement WHERE movement.type = 'adjust'
    UNION ALL
    SELECT line.stock_item_id, stock_count.created_at
    FROM app.stock_count_lines AS line JOIN app.stock_counts AS stock_count ON stock_count.id = line.stock_count_id
  ) AS times
  GROUP BY times.stock_item_id
),
undone AS (
  -- Each line an undo received, and how many of it the delete before took back
  SELECT movement.stock_purchase_id, movement.stock_item_id, movement.quantity_change, movement.created_at,
    (
      SELECT count(*) FROM app.stock_item_movements AS taken
      WHERE taken.stock_purchase_id = movement.stock_purchase_id
        AND taken.stock_item_id = movement.stock_item_id
        AND taken.type = 'reverted'
        AND taken.quantity_change = -movement.quantity_change
        AND taken.note = 'Purchase #' || purchase.stock_purchase_number || ' deleted'
        AND taken.created_at > arrival.previous_at AND taken.created_at < movement.created_at
    ) AS taken_back
  FROM app.stock_item_movements AS movement
  JOIN arrival ON arrival.stock_purchase_id = movement.stock_purchase_id AND arrival.created_at = movement.created_at
  JOIN app.stock_purchases AS purchase ON purchase.id = movement.stock_purchase_id
  LEFT JOIN counted ON counted.stock_item_id = movement.stock_item_id
  WHERE movement.type = 'received' AND arrival.previous_at IS NOT NULL
    AND (counted.counted_at IS NULL OR counted.counted_at < movement.created_at)
  GROUP BY movement.stock_purchase_id, movement.stock_item_id, movement.quantity_change, movement.created_at,
    purchase.stock_purchase_number, arrival.previous_at
),
rightful AS (
  -- An extra receipt is taken back and received again by the next delete and undo, so what is
  -- rightfully there is the least any of those deletes took
  SELECT undone.stock_purchase_id, undone.stock_item_id, undone.quantity_change,
    min(undone.taken_back) AS lines, max(undone.created_at) AS created_at
  FROM undone
  GROUP BY undone.stock_purchase_id, undone.stock_item_id, undone.quantity_change
),
receipt AS (
  -- The last undo's receipts still standing
  SELECT movement.id, movement.organization_id, movement.stock_item_id, movement.stock_purchase_id,
    movement.quantity_change, rightful.lines,
    row_number() OVER (
      PARTITION BY movement.stock_purchase_id, movement.stock_item_id, movement.quantity_change
      ORDER BY movement.id
    ) AS place
  FROM rightful
  JOIN app.stock_item_movements AS movement ON movement.stock_purchase_id = rightful.stock_purchase_id
    AND movement.stock_item_id = rightful.stock_item_id AND movement.type = 'received'
    AND movement.quantity_change = rightful.quantity_change AND movement.created_at = rightful.created_at
  WHERE NOT EXISTS (
    SELECT 1 FROM app.stock_item_movements AS later WHERE later.reverts_stock_item_movement_id = movement.id
  )
),
extra AS (
  SELECT receipt.id, receipt.organization_id, receipt.stock_item_id, receipt.stock_purchase_id,
    receipt.quantity_change,
    sum(receipt.quantity_change) OVER (PARTITION BY receipt.stock_item_id ORDER BY receipt.id) AS taken
  FROM receipt
  WHERE receipt.place > receipt.lines
    AND NOT EXISTS (
      -- Taken out by hand since, as damaged or returned
      SELECT 1 FROM app.stock_item_movements AS later
      WHERE later.stock_item_id = receipt.stock_item_id AND later.id > receipt.id
        AND later.type IN ('damaged', 'returned') AND later.quantity_change = -receipt.quantity_change
    )
),
fixable AS (
  SELECT extra.id, extra.organization_id, extra.stock_item_id, extra.stock_purchase_id,
    extra.quantity_change, item.quantity - extra.taken AS quantity_after
  FROM extra
  JOIN app.stock_items AS item ON item.id = extra.stock_item_id
  WHERE item.deleted_at IS NULL AND item.quantity >= extra.taken
),
reverted AS (
  INSERT INTO app.stock_item_movements (
    public_id, organization_id, stock_item_id, type, quantity_change, quantity_after, note,
    stock_purchase_id, reverts_stock_item_movement_id, revert_reason
  )
  SELECT 'smov_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 21),
    fixable.organization_id, fixable.stock_item_id, 'reverted', -fixable.quantity_change,
    fixable.quantity_after, 'Added again by mistake when the purchase''s delete was undone',
    fixable.stock_purchase_id, fixable.id, 'mistake'
  FROM fixable
  ORDER BY fixable.id
  RETURNING stock_item_id, quantity_change
)
UPDATE app.stock_items AS item
SET quantity = item.quantity + change.total
FROM (SELECT stock_item_id, sum(quantity_change) AS total FROM reverted GROUP BY stock_item_id) AS change
WHERE item.id = change.stock_item_id;
--> statement-breakpoint

WITH ledger AS (
  SELECT movement.id, movement.stock_item_id, movement.type, movement.quantity_change, movement.quantity_after,
    item.size_per_unit, item.quantity, item.updated_at > item.created_at AS is_edited,
    lag(movement.quantity_after, 1, 0::numeric) OVER history AS quantity_before,
    max(movement.id) FILTER (
      WHERE movement.type = 'adjust' OR movement.quantity_after * 4 = trunc(movement.quantity_after * 4)
    ) OVER (PARTITION BY movement.stock_item_id) AS last_count_id,
    max(movement.id) OVER (PARTITION BY movement.stock_item_id) AS last_id
  FROM app.stock_item_movements AS movement
  JOIN app.stock_items AS item ON item.id = movement.stock_item_id
  WHERE item.size_per_unit IS NOT NULL
  WINDOW history AS (PARTITION BY movement.stock_item_id ORDER BY movement.id)
),
sound AS (
  SELECT ledger.stock_item_id FROM ledger
  GROUP BY ledger.stock_item_id
  HAVING bool_and(ledger.quantity_before + ledger.quantity_change = ledger.quantity_after)
    AND bool_and(ledger.id <> ledger.last_id OR ledger.quantity_after = ledger.quantity)
),
exact AS (
  -- The amount of the count it starts from is the balance that set; any other movement's is what it moved
  SELECT ledger.id, ledger.stock_item_id, ledger.type, ledger.quantity_change, ledger.quantity_after, ledger.quantity_before,
    typed.amount IS NULL AND NOT counted.is_count AND counted.amount <> round(counted.amount, 2) AS by_hand,
    COALESCE(typed.amount, counted.amount) * CASE WHEN counted.is_count THEN 1 ELSE sign(ledger.quantity_change) END AS amount
  FROM ledger
  JOIN sound ON sound.stock_item_id = ledger.stock_item_id
  CROSS JOIN LATERAL (
    SELECT ledger.id IS NOT DISTINCT FROM ledger.last_count_id AS is_count,
      CASE WHEN ledger.id = ledger.last_count_id THEN ledger.quantity_after ELSE abs(ledger.quantity_change) END AS amount
  ) AS counted
  LEFT JOIN LATERAL (
    SELECT round(counted.amount * ledger.size_per_unit / step.size) * step.size / ledger.size_per_unit AS amount
    FROM (VALUES (1, 1::numeric), (2, 0.5), (3, 0.1)) AS step (place, size)
    WHERE ledger.size_per_unit * 0.0005 <= step.size / 4
      AND (step.size >= 0.5 OR NOT ledger.is_edited)
      AND round(counted.amount * ledger.size_per_unit / step.size) > 0
      AND round(round(counted.amount * ledger.size_per_unit / step.size) * step.size / ledger.size_per_unit, 3) = round(counted.amount, 3)
    ORDER BY step.place
    LIMIT 1
  ) AS typed ON true
  WHERE ledger.id >= COALESCE(ledger.last_count_id, 0)
),
replayed AS (
  SELECT exact.id, exact.stock_item_id, exact.type, exact.by_hand, exact.quantity_change, exact.quantity_after, exact.quantity_before,
    round(sum(exact.amount) OVER (PARTITION BY exact.stock_item_id ORDER BY exact.id), 9) AS new_after
  FROM exact
),
changed AS (
  SELECT replayed.id, replayed.stock_item_id, replayed.by_hand, replayed.quantity_change, replayed.quantity_after, replayed.new_after,
    replayed.new_after - lag(replayed.new_after, 1, replayed.quantity_before)
      OVER (PARTITION BY replayed.stock_item_id ORDER BY replayed.id) AS new_change
  FROM replayed
),
repairable AS (
  SELECT changed.stock_item_id, (array_agg(changed.new_after ORDER BY changed.id DESC))[1] AS quantity
  FROM changed
  GROUP BY changed.stock_item_id
  HAVING bool_and(changed.new_after >= 0) AND NOT bool_or(changed.by_hand)
    AND bool_and(sign(changed.new_change) = sign(changed.quantity_change))
    AND bool_or(changed.new_after <> changed.quantity_after)
),
movements AS (
  UPDATE app.stock_item_movements AS movement
  SET quantity_change = changed.new_change, quantity_after = changed.new_after
  FROM changed
  JOIN repairable ON repairable.stock_item_id = changed.stock_item_id
  WHERE movement.id = changed.id
    AND (movement.quantity_after <> changed.new_after OR movement.quantity_change <> changed.new_change)
  RETURNING movement.id
)
UPDATE app.stock_items AS item
SET quantity = repairable.quantity
FROM repairable
WHERE item.id = repairable.stock_item_id;
--> statement-breakpoint

ALTER TABLE app.stock_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_purchases FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_item_movements FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_counts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_count_lines FORCE ROW LEVEL SECURITY;
