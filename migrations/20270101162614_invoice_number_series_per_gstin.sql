-- Migration: invoice_number_series_per_gstin
-- Created: 2027-01-01T16:26:14.683Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-visits-checkout-and-patient-file (bug 73, VC3–VC7, VC23): the GST invoice number runs one series per
-- GSTIN and financial year (D23). Branches that share a GSTIN (one registration per state) share one
-- count, so two bills never carry the same number under the same GSTIN; a branch without a GSTIN runs
-- its own series, as before. A clinic bill and a pharmacy sale take the same count.
--
-- 1. `app.invoices.invoice_series` — the series a bill's number was taken from
--    (`invoices:gstin:<GSTIN>` or `invoices:<branch_id>`), set by the trigger when a bill arrives
--    without one (one it brings is kept, and checked — point 6). Old bills keep '' and
--    their numbers: nothing is renumbered. The next migration makes the number unique per series.
-- 2. `app.fn_assign_invoice_number()` counts on `<series>:<financial year>`. Under one GSTIN the
--    numbers run 0001, 0002, … with no gap (VC23, the GST rule: consecutive per GSTIN and year): a
--    GSTIN counter with no row starts at 1. Two first bills at once: the counter upsert serializes
--    them, each gets its own number.
-- 3. The GSTIN counters are seeded now, once, from the per-branch counters (the highest across the
--    branches sharing a GSTIN), so the count goes on where the branches stopped and no number
--    printed before this release is handed out again.
-- 4. A branch whose GSTIN is removed goes back to its own series, which starts after the highest
--    number the branch printed in each financial year under any series (`trg_branches_invoice_series_
--    after_gst_removed`): it never prints a number twice in a year. The bill's trigger reads the
--    branch's GSTIN FOR SHARE, so a bill being numbered and a GSTIN change wait for each other —
--    the change's count sees every bill printed under the old GSTIN. Done when the GSTIN changes,
--    not on every bill: the bill path stays one counter upsert. A GSTIN given (back) to a branch
--    needs nothing — its counter only grows, so it goes on after every number printed under it.
--    The FOR SHARE lock also makes any edit of that branch (name, hours) wait for the bills being
--    numbered at that moment — milliseconds; branches are rarely edited. A branch that GAINS a GSTIN
--    mid-year prints under the GSTIN's count, which may repeat a number the branch printed earlier
--    on its own (non-GST) series; GST numbers run per GSTIN, so this is allowed (VC24).
-- 5. The bill's kept GSTIN (`invoices.gst_number`, 20261230081818) is set from the same locked read
--    as its series, so the GSTIN printed on a bill is always the one it is counted under (VC25).
-- 6. A bill that arrives with its own number (an import, a repair) still gets its series, so the
--    unique index covers it — and its GSTIN from the same read, whatever it brought: a bill is
--    counted, and prints, under its branch's GSTIN at numbering. `chk_invoices_invoice_series` ties
--    the series to the bill's own GSTIN (or, without one, to its branch), so no write can print one
--    GSTIN and count under another; '' marks a bill numbered before the series and is exempt.
--
-- Deploy off-peak: the file holds ACCESS EXCLUSIVE on invoices, branches and record_counters until
-- it commits (the column and the seed scan); the series CHECK is added NOT VALID and validated by the
-- next migration.
--
-- A re-run changes nothing: the column is IF NOT EXISTS, the function is replaced, the seed keeps the
-- higher count. The tables are FORCE RLS and the migrator is RLS-subject: the data statements run
-- between NO FORCE and FORCE, in one transaction; the tables are taken in the order a bill takes them
-- (the invoice, its branch, the counter).

ALTER TABLE app.invoices ADD COLUMN IF NOT EXISTS invoice_series varchar(40) DEFAULT '' NOT NULL;
--> statement-breakpoint
ALTER TABLE app.invoices DROP CONSTRAINT IF EXISTS chk_invoices_invoice_series;
--> statement-breakpoint
ALTER TABLE app.invoices ADD CONSTRAINT chk_invoices_invoice_series
  CHECK (
    invoice_series = ''
    OR (gst_number IS NOT NULL AND invoice_series = 'invoices:gstin:' || gst_number)
    OR (gst_number IS NULL AND invoice_series = 'invoices:' || branch_id::text)
  ) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.invoices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.branches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.record_counters NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 3. The GSTIN counters, from the per-branch counters of the branches holding each GSTIN
INSERT INTO app.record_counters AS counter (organization_id, counter_key, last_value)
SELECT
  branch.organization_id,
  'invoices:gstin:' || branch.gst_number || ':' || split_part(legacy.counter_key, ':', 3),
  max(legacy.last_value)
FROM app.record_counters AS legacy
JOIN app.branches AS branch
  ON branch.organization_id = legacy.organization_id
  AND branch.id::text = split_part(legacy.counter_key, ':', 2)
WHERE legacy.counter_key ~ '^invoices:[0-9]+:[0-9]{4}-[0-9]{2}$'
  AND branch.gst_number IS NOT NULL
GROUP BY branch.organization_id, branch.gst_number, split_part(legacy.counter_key, ':', 3)
ON CONFLICT (organization_id, counter_key)
  DO UPDATE SET last_value = greatest(counter.last_value, excluded.last_value);
--> statement-breakpoint

ALTER TABLE app.invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.branches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.record_counters FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 2. app.fn_assign_invoice_number() — the GST invoice number (D23): consecutive per GSTIN (a branch
-- without one: per branch) and financial year (April–March), `2026-27/0042`; the financial year comes
-- from the invoice date. Never reused (a cancelled invoice keeps its number).
CREATE OR REPLACE FUNCTION app.fn_assign_invoice_number() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
DECLARE
  year_start integer;
  next_number integer;
  branch_gst_number varchar(15);
  series_counter_key text;
BEGIN
  IF NEW.invoice_series = '' THEN
    -- FOR SHARE: a GSTIN change waits for this bill, and this bill for the change (step 4)
    SELECT branch.gst_number INTO branch_gst_number
    FROM app.branches AS branch
    WHERE branch.id = NEW.branch_id AND branch.organization_id = NEW.organization_id
    FOR SHARE;

    -- The GSTIN the bill prints is the one it is counted under (the bill's GSTIN, bug 76): both come
    -- from this locked read, so a GSTIN changed after the app read it cannot split them (VC25).
    NEW.gst_number := branch_gst_number;

    IF branch_gst_number IS NULL THEN
      NEW.invoice_series := 'invoices:' || NEW.branch_id::text;
    ELSE
      NEW.invoice_series := 'invoices:gstin:' || branch_gst_number;
    END IF;
  END IF;

  IF NEW.invoice_number IS NULL OR NEW.invoice_number = '' THEN
    year_start := extract(year FROM NEW.invoice_date)::integer
      - CASE WHEN extract(month FROM NEW.invoice_date) >= 4 THEN 0 ELSE 1 END;
    NEW.financial_year := year_start::text || '-' || lpad(((year_start + 1) % 100)::text, 2, '0');
    series_counter_key := NEW.invoice_series || ':' || NEW.financial_year;

    INSERT INTO app.record_counters AS c (organization_id, counter_key, last_value)
    VALUES (NEW.organization_id, series_counter_key, 1)
    ON CONFLICT (organization_id, counter_key) DO UPDATE SET last_value = c.last_value + 1
    RETURNING c.last_value INTO next_number;
    NEW.invoice_number := NEW.financial_year || '/' || lpad(next_number::text, greatest(4, length(next_number::text)), '0');
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint

-- 4. app.fn_branch_invoice_series_after_gst_removed() — a branch that loses its GSTIN numbers on its
-- own series again (D23); each year's counter moves past the highest number the branch printed that
-- year, under any series, so no number of the branch repeats. Only raises a counter.
CREATE OR REPLACE FUNCTION app.fn_branch_invoice_series_after_gst_removed() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  INSERT INTO app.record_counters AS c (organization_id, counter_key, last_value)
  SELECT NEW.organization_id,
    'invoices:' || NEW.id::text || ':' || printed.financial_year,
    max(split_part(printed.invoice_number, '/', 2)::integer)
  FROM app.invoices AS printed
  WHERE printed.branch_id = NEW.id
    AND printed.organization_id = NEW.organization_id
    AND printed.invoice_number ~ '^[0-9]{4}-[0-9]{2}/[0-9]+$'
  GROUP BY printed.financial_year
  ON CONFLICT (organization_id, counter_key)
    DO UPDATE SET last_value = greatest(c.last_value, excluded.last_value);
  RETURN NULL;
END;
$$;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_branches_invoice_series_after_gst_removed ON app.branches;
--> statement-breakpoint
CREATE TRIGGER trg_branches_invoice_series_after_gst_removed
AFTER UPDATE OF gst_number ON app.branches
FOR EACH ROW
WHEN (OLD.gst_number IS NOT NULL AND NEW.gst_number IS NULL)
EXECUTE FUNCTION app.fn_branch_invoice_series_after_gst_removed();
--> statement-breakpoint

-- 7. app.fn_invoices_gst_number_for_previous_release() (20261230081818, bug 76) — a bill that arrives
-- with its series already set keeps the GSTIN it brought (null included): filling one from the branch
-- as it is now could print a GSTIN the bill was not counted under, which `chk_invoices_invoice_series`
-- refuses (VC25). A bill with no series yet is left to the numbering trigger, which sets both.
CREATE OR REPLACE FUNCTION app.fn_invoices_gst_number_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  IF NEW.gst_number IS NULL AND NEW.invoice_series = '' THEN
    SELECT branch.gst_number INTO NEW.gst_number
    FROM app.branches AS branch
    WHERE branch.id = NEW.branch_id;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_invoices_gst_number_for_previous_release() OWNER TO clinozy_be_owner;
