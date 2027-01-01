-- Migration: invoices_gst_number
-- Created: 2026-12-30T08:18:18.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-day-close-and-bill-form (bug 76, routes-final § 3): a bill keeps its branch's GSTIN as it was when
-- the bill was made, so a reprint shows the same GSTIN whoever prints it and whatever the branch says
-- later — a closed branch's bill included.
--
-- - Every bill already there takes its branch's GSTIN of today, once (null where the branch has none).
-- - The check is the branch's own (`chk_branches_gst_number`, validated), added NOT VALID: every write
--   from here on obeys it; the next file validates the rows filled here.
-- - The previous release keeps inserting bills without it while this deploys, and after a rollback: a
--   trigger fills it from the branch, as the new release does itself. Temporary — dropped with the other
--   previous-release triggers (docs/reference/data/migrations.md).
--
-- A re-run changes no bill and keeps the check as it is (the runner applies each file once by name). The tables are FORCE RLS and the migrator is RLS-subject: the fill runs
-- between NO FORCE and FORCE, in one transaction; the tables are taken in the order a bill takes them.

ALTER TABLE app.branches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE app.invoices
  ADD COLUMN IF NOT EXISTS gst_number VARCHAR(15);
--> statement-breakpoint

UPDATE app.invoices AS invoice
SET gst_number = branch.gst_number
FROM app.branches AS branch
WHERE branch.id = invoice.branch_id
  AND branch.organization_id = invoice.organization_id
  AND branch.gst_number IS NOT NULL
  AND invoice.gst_number IS NULL;
--> statement-breakpoint

ALTER TABLE app.branches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $$
BEGIN
  -- A re-run keeps the validated check (20261230045352 guards its check the same way).
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.invoices'::regclass AND conname = 'chk_invoices_gst_number'
  ) THEN
    ALTER TABLE app.invoices
      ADD CONSTRAINT chk_invoices_gst_number
      CHECK (gst_number ~ '^\d{2}[A-Z]{5}\d{4}[A-Z]\d[Z][A-Z\d]$') NOT VALID;
  END IF;
END $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.fn_invoices_gst_number_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  IF NEW.gst_number IS NULL THEN
    SELECT branch.gst_number INTO NEW.gst_number
    FROM app.branches AS branch
    WHERE branch.id = NEW.branch_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_invoices_gst_number_for_previous_release() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_invoices_gst_number_for_previous_release ON app.invoices;
--> statement-breakpoint
CREATE TRIGGER trg_invoices_gst_number_for_previous_release
BEFORE INSERT ON app.invoices
FOR EACH ROW
WHEN (NEW.gst_number IS NULL)
EXECUTE FUNCTION app.fn_invoices_gst_number_for_previous_release();
