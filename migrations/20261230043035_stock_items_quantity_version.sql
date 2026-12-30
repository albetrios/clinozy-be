-- Migration: stock_items_quantity_version
-- Created: 2026-12-30T04:30:35.503Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-stock-checks-and-typed-numbers (bug 51): how many times an item's balance was moved. A count is
-- saved only when nothing moved since the person saw the stock; comparing the figures alone misses a use
-- and a receipt that cancel out. Additive with a constant default: no rewrite, no fill needed — the number
-- is only ever compared with itself.

ALTER TABLE app.stock_items ADD COLUMN IF NOT EXISTS quantity_version integer NOT NULL DEFAULT 0;
