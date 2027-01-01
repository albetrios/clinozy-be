-- migration-transaction: none reason="CREATE INDEX CONCURRENTLY and DROP INDEX CONCURRENTLY cannot run in a transaction"
-- Migration: invoice_number_series_unique_index
-- Created: 2027-01-01T16:26:16.138Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-visits-checkout-and-patient-file (bug 73, VC3–VC7): an invoice number is unique in its series
-- (one GSTIN, or one branch without a GSTIN) and financial year — the rule the GST return holds the
-- clinic to. It replaces the per-branch unique number: branches sharing a GSTIN now share one count,
-- and a branch whose GSTIN changes counts on another series. Bills numbered before
-- 20270101162614_invoice_number_series_per_gstin.sql have no series ('') and stay out of it; their
-- numbers do not change. Built without blocking bills.
--
-- Re-run after a build that aborted (the runner refuses to record an INVALID index, and runs the file
-- again from the top): the invalid index is renamed aside and dropped, then built again — a valid one
-- is kept as it is. The old index is dropped only once the new one is valid: the guard stops the file
-- before the drop otherwise, so a bill's number is never left without a unique index. A leftover
-- renamed-aside index from an earlier run is dropped first, so the rename can never collide.
-- Last, the series CHECK added NOT VALID by the previous migration is validated (a scan that lets
-- bills go on; every row is '' or a trigger-set series).
--
-- Ship this file in the same deploy as 20270101162614 (the runner applies both in one go): until
-- the per-branch index is dropped here, a branch with its own numbers this year that is given a
-- GSTIN new to the clinic would take 0001 again and the old index would refuse that bill.

DROP INDEX CONCURRENTLY IF EXISTS app.idx_invoices_series_financial_year_number_invalid;
--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index AS built
    JOIN pg_class AS index_class ON index_class.oid = built.indexrelid
    JOIN pg_namespace AS index_schema ON index_schema.oid = index_class.relnamespace
    WHERE index_schema.nspname = 'app'
      AND index_class.relname = 'idx_invoices_series_financial_year_number'
      AND NOT (built.indisvalid AND built.indisready)
  ) THEN
    ALTER INDEX app.idx_invoices_series_financial_year_number
      RENAME TO idx_invoices_series_financial_year_number_invalid;
  END IF;
END;
$$;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS app.idx_invoices_series_financial_year_number_invalid;
--> statement-breakpoint
CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_invoices_series_financial_year_number
  ON app.invoices USING btree (organization_id, invoice_series, financial_year, invoice_number)
  WHERE invoice_series <> '';
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_index AS built
    JOIN pg_class AS index_class ON index_class.oid = built.indexrelid
    JOIN pg_namespace AS index_schema ON index_schema.oid = index_class.relnamespace
    WHERE index_schema.nspname = 'app'
      AND index_class.relname = 'idx_invoices_series_financial_year_number'
      AND built.indisvalid
      AND built.indisready
  ) THEN
    RAISE EXCEPTION 'idx_invoices_series_financial_year_number is not valid: the per-branch index stays';
  END IF;
END;
$$;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS app.idx_invoices_branch_financial_year_number;
--> statement-breakpoint
ALTER TABLE app.invoices VALIDATE CONSTRAINT chk_invoices_invoice_series;
