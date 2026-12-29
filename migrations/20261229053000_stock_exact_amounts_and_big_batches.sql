-- Migration: stock_exact_amounts_and_big_batches
-- Created: 2026-12-29T05:30:00.000Z
-- Reference: docs/reference/data/migrations.md
-- migration-safety: allow alter_column_type reason="numeric(12,3) to numeric(18,9) keeps every value and the whole-number digits; the two tables hold a clinic's consumables (small), and the rewrite is one short lock."
--
-- fix-lane-eight-edge-cases (bugs 58, 60, 65).
--
-- 1. Bug 60 — a stock balance and its movements keep nine decimals, so an amount in the item's measure
--    reads back whole: 10 g of a 30 g tube was kept as 0.333, and three of them left 0.001.
-- 2. Bug 58 — a batch counts units, so it holds up to 9999 packs of the largest pack (1000 units); the
--    write checks 9999 packs of its own medicine.
-- 3. Bug 65 — packs given free that come back alone give nothing back: a return of 0 has no credit note.
--
-- The previous release's writes fit it: three decimals, batches up to 9999, returns above 0 with their
-- credit note. While it still serves (the swap, a rollback) it reads a third of a unit as 0.333, so
-- using or counting such an item down to nothing can answer that too little is in stock; trying again
-- on the new release works.

ALTER TABLE app.stock_items
  ALTER COLUMN quantity TYPE NUMERIC(18, 9);
--> statement-breakpoint
ALTER TABLE app.stock_item_movements
  ALTER COLUMN quantity_change TYPE NUMERIC(18, 9),
  ALTER COLUMN quantity_after TYPE NUMERIC(18, 9);
--> statement-breakpoint

ALTER TABLE app.medicine_batches DROP CONSTRAINT IF EXISTS chk_medicine_batches_quantity;
--> statement-breakpoint
ALTER TABLE app.medicine_batches ADD CONSTRAINT chk_medicine_batches_quantity
  CHECK (quantity >= 0 AND quantity <= 9999000) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.medicine_batches VALIDATE CONSTRAINT chk_medicine_batches_quantity;
--> statement-breakpoint

ALTER TABLE app.medical_sale_returns ALTER COLUMN invoice_credit_note_id DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE app.medical_sale_returns DROP CONSTRAINT IF EXISTS chk_medical_sale_returns_amount;
--> statement-breakpoint
ALTER TABLE app.medical_sale_returns ADD CONSTRAINT chk_medical_sale_returns_amount
  CHECK (amount >= 0 AND (amount = 0) = (invoice_credit_note_id IS NULL)) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.medical_sale_returns VALIDATE CONSTRAINT chk_medical_sale_returns_amount;
