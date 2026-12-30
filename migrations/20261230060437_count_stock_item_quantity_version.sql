-- Migration: count_stock_item_quantity_version
-- Created: 2026-12-30T06:04:37.941Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-stock-checks-and-typed-numbers (bug 51): the database counts `quantity_version` up whenever an item's
-- balance changes, so no writer can forget to: the previous release still serving during the deploy (or after
-- a rollback) and a repair written in SQL included. A balance moved without it would let a count overwrite
-- that movement.

CREATE OR REPLACE FUNCTION app.fn_count_stock_item_quantity_version() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  NEW.quantity_version := OLD.quantity_version + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_count_stock_item_quantity_version() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_stock_items_quantity_version ON app.stock_items;
--> statement-breakpoint
CREATE TRIGGER trg_stock_items_quantity_version BEFORE UPDATE OF quantity ON app.stock_items
FOR EACH ROW WHEN (NEW.quantity IS DISTINCT FROM OLD.quantity)
EXECUTE FUNCTION app.fn_count_stock_item_quantity_version();
