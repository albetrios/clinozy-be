-- Migration: invoices_paid_in_full_at
-- Created: 2027-01-01T16:41:40.848Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-tasks-and-reminders (bug 134, TR15): a bill records the last moment it was paid in full. The
-- `payment_due` rule counts a debt from the later of the bill's creation and that moment, so a part
-- payment or an edit is the same debt (one reminder), and a bill due again after it was paid in full
-- — a payment deleted as a mistake, a bill edited up — is a new debt, however its earlier task closed
-- (by the app, by a person, or handled by the app for the clinic).
--
-- - Nullable, no default: no rewrite. Empty means "never paid in full since this column exists" and
--   the rule falls back to the bill's creation, as before.
-- - The database keeps it, so no writer can forget to: every payment, refund and edit path, the
--   previous release still serving during the deploy (or after a rollback), and a repair in SQL
--   that changes an amount. A write that sets this column itself is trusted, not checked.
--   The trigger reads the same sum as the generated `due_amount` (total − paid − refunded), since a
--   BEFORE trigger runs before generated columns are computed.
-- - Bills already paid in full take their last update as that moment — the best this data knows —
--   inside the FORCE ROW LEVEL SECURITY bracket the fill needs (the migrator is RLS-subject). The
--   fill runs before the trigger exists, so it sets the new column and nothing else.
--
-- - The moment is the wall clock when the row is written (`clock_timestamp()`), not the start of
--   the paying transaction (`now()`). That narrows the race, it does not close it: a rules run that
--   opens a task after this write but before the paying transaction commits still sits after the
--   moment, so the window is the rest of that transaction — short, since the write comes last.
--
-- A re-run changes nothing.

ALTER TABLE app.invoices ADD COLUMN IF NOT EXISTS paid_in_full_at timestamptz;
--> statement-breakpoint

ALTER TABLE app.invoices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE app.invoices
SET paid_in_full_at = updated_at
WHERE deleted_at IS NULL
  AND total - paid_amount - refunded_amount <= 0
  AND paid_in_full_at IS NULL;
--> statement-breakpoint

ALTER TABLE app.invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.fn_invoices_paid_in_full_at() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  IF NEW.total - NEW.paid_amount - NEW.refunded_amount <= 0
    AND (TG_OP = 'INSERT' OR OLD.total - OLD.paid_amount - OLD.refunded_amount > 0) THEN
    NEW.paid_in_full_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_invoices_paid_in_full_at() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_invoices_paid_in_full_at ON app.invoices;
--> statement-breakpoint
CREATE TRIGGER trg_invoices_paid_in_full_at
BEFORE INSERT OR UPDATE OF total, paid_amount, refunded_amount ON app.invoices
FOR EACH ROW
EXECUTE FUNCTION app.fn_invoices_paid_in_full_at();
