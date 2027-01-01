-- Migration: day_close_event_figures
-- Created: 2026-12-30T07:57:17.978Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-day-close-and-bill-form (bugs 77 and 81, routes-final § 1 rev 2):
--
-- 1. Every day-close event keeps its own figures. A close keeps its count, expected cash and reason —
--    a reopen clears them from the day, never from its event, so the log shows each close of a day
--    that was reopened. An opening, a recount and the new `carried` event keep the opening they set.
-- 2. The kind `carried`: an earlier day closed after this one opened, and its count became this day's
--    carried opening (bug 77).
-- 3. The events already there are filled once from their own text — the server wrote it with the
--    figures in it ("Counted ₹2,900.00, expected ₹3,000.00", "Auto-closed: counted as expected
--    ₹3,000.00", "Opening cash ₹2,000.00", "Recounted ₹2,500.00 (carried ₹2,000.00)") — and the last
--    close of a day still closed gets the day's difference reason. The reason of a close a reopen
--    undid is gone; its event keeps its count and expected cash.
-- 4. The previous release writes events without figures during the deploy and after a rollback: a
--    trigger fills them from the day, as this release writes them itself. Temporary — dropped with the
--    other previous-release triggers (docs/reference/data/migrations.md).
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the fill runs
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on both tables until commit — taken
-- first, together, in the order a close takes them (the day, then its events), so a close of the
-- previous release in flight finishes before it instead of meeting it in a deadlock. One pass over
-- the events.

LOCK TABLE app.day_closes, app.day_close_events IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint

ALTER TABLE app.day_close_events ADD COLUMN IF NOT EXISTS counted_cash NUMERIC(12, 2);
--> statement-breakpoint
ALTER TABLE app.day_close_events ADD COLUMN IF NOT EXISTS expected_cash NUMERIC(12, 2);
--> statement-breakpoint
ALTER TABLE app.day_close_events ADD COLUMN IF NOT EXISTS difference_reason VARCHAR(280);
--> statement-breakpoint
ALTER TABLE app.day_close_events ADD COLUMN IF NOT EXISTS opening_cash NUMERIC(12, 2);
--> statement-breakpoint

-- Wider than before: every row already there holds one of the old kinds.
ALTER TABLE app.day_close_events DROP CONSTRAINT IF EXISTS chk_day_close_events_kind;
--> statement-breakpoint
ALTER TABLE app.day_close_events ADD CONSTRAINT chk_day_close_events_kind
  CHECK (kind IN ('opened', 'recounted', 'carried', 'closed', 'auto_closed', 'reopened')) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.day_close_events VALIDATE CONSTRAINT chk_day_close_events_kind;
--> statement-breakpoint

ALTER TABLE app.day_closes NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_close_events NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE app.day_close_events AS event
SET
  counted_cash = CASE WHEN event.kind IN ('closed', 'auto_closed') THEN
    replace((regexp_match(event.text, 'ounted (?:as expected )?₹(-?[0-9,]+\.[0-9]{2})'))[1], ',', '')::numeric
  END,
  expected_cash = CASE WHEN event.kind IN ('closed', 'auto_closed') THEN
    replace((regexp_match(event.text, 'expected ₹(-?[0-9,]+\.[0-9]{2})'))[1], ',', '')::numeric
  END,
  opening_cash = CASE
    WHEN event.kind = 'opened' THEN
      replace((regexp_match(event.text, '^Opening cash ₹([0-9,]+\.[0-9]{2})'))[1], ',', '')::numeric
    WHEN event.kind = 'recounted' THEN
      replace((regexp_match(event.text, '^Recounted ₹([0-9,]+\.[0-9]{2})'))[1], ',', '')::numeric
  END,
  difference_reason = (
    SELECT day.difference_reason
    FROM app.day_closes AS day
    WHERE day.id = event.day_close_id
      AND day.status = 'closed'
      AND event.id = (
        SELECT latest.id
        FROM app.day_close_events AS latest
        WHERE latest.day_close_id = day.id AND latest.kind IN ('closed', 'auto_closed')
        ORDER BY latest.occurred_at DESC, latest.id DESC
        LIMIT 1
      )
  )
WHERE event.kind IN ('opened', 'recounted', 'closed', 'auto_closed')
  AND event.counted_cash IS NULL
  AND event.expected_cash IS NULL
  AND event.opening_cash IS NULL;
--> statement-breakpoint

ALTER TABLE app.day_close_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_closes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The previous release writes a step's event after its day, with no figures: they are the day's then.
CREATE OR REPLACE FUNCTION app.fn_day_close_events_figures_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
DECLARE
  day_row app.day_closes%ROWTYPE;
BEGIN
  SELECT * INTO day_row FROM app.day_closes WHERE id = NEW.day_close_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  IF NEW.kind IN ('closed', 'auto_closed') THEN
    NEW.counted_cash := day_row.counted_cash;
    NEW.expected_cash := day_row.expected_cash;
    NEW.difference_reason := day_row.difference_reason;
  ELSIF NEW.kind IN ('opened', 'recounted') THEN
    NEW.opening_cash := day_row.opening_cash;
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_day_close_events_figures_for_previous_release() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_day_close_events_figures_for_previous_release ON app.day_close_events;
--> statement-breakpoint
CREATE TRIGGER trg_day_close_events_figures_for_previous_release
BEFORE INSERT ON app.day_close_events
FOR EACH ROW
WHEN (
  NEW.counted_cash IS NULL AND NEW.expected_cash IS NULL AND NEW.opening_cash IS NULL
  AND NEW.kind IN ('opened', 'recounted', 'closed', 'auto_closed')
)
EXECUTE FUNCTION app.fn_day_close_events_figures_for_previous_release();
