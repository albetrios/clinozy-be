-- Migration: invoice_items_final_amount
-- Created: 2027-01-01T17:37:33.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 185, RC14, RC15): a line's discount was kept only as
-- a two-decimal percent, so a typed Final of ₹4,000 on ₹3,500 + 18% became ₹3,999.91. A line may
-- now keep the amount agreed with the patient (`final_amount`, GST included) — a bill line or a
-- medicine sale line; the server prices the line to it exactly and still stores the percent it comes
-- to, so the previous release reads a sensible value during the deploy.
--
-- - Nullable, no default, no backfill: every line saved before keeps null and is priced and printed
--   exactly as it was (its percent); no money column is touched (RC5). Dropping the column undoes it.
-- - The check is added NOT VALID; 20270101173734_validate_invoice_items_final_amount.sql validates it.
--
-- A re-run changes nothing.

ALTER TABLE app.invoice_items
  ADD COLUMN IF NOT EXISTS final_amount NUMERIC(12, 2) NULL;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.invoice_items'::regclass
      AND conname = 'chk_invoice_items_final_amount'
  ) THEN
    ALTER TABLE app.invoice_items
      ADD CONSTRAINT chk_invoice_items_final_amount
      CHECK (final_amount IS NULL OR final_amount >= 0) NOT VALID;
  END IF;
END;
$$;
