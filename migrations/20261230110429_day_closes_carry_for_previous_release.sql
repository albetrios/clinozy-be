-- Migration: day_closes_carry_for_previous_release
-- Created: 2026-12-30T11:04:29.056Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-day-close-and-bill-form (bug 77, DC20 — the pre-merge review). The previous release never
-- carries a close forward: a close of an earlier day — a person's, or its hourly auto-close — leaves a
-- later open day on the count it carried before, and its reopen of a carried day keeps that count.
-- Migrations run before the rollout, so that release keeps closing days while this one rolls out, and
-- again after a rollback; the one-time repair (20261230092209) cannot see those closes. This file:
--
-- 1. A trigger completes that release's close and reopen as this release writes them itself: a day
--    that closes carries its count to the later open days of its branch whose opening was carried, up
--    to the next closed day (`carryCountedCash`); a carried day that reopens takes the count of the
--    last closed day before it (`prepareDayReopen`), each with a `carried` event worded as the
--    release words it, by who closed or reopened it. It runs with the update, so that release's
--    auto-close, which closes a branch's due days one after another in one transaction, reads the
--    next day's opening already carried. For this release it finds nothing to do: this release
--    carries a close before it changes the status (DC24) — the later days are its own by then, so the
--    trigger takes them at once and finds each at the count — and its reopen carries in the same
--    update. The suite keeps it off to prove this release's own carry. Temporary — dropped with the
--    other previous-release triggers (docs/reference/data/migrations.md).
-- 2. The repair of 20261230092209 runs once more under the same rule, for a day a close of the
--    previous release left stale between that file and this one. A re-run changes nothing.
-- 3. The figures each event keeps are checked (the review, minor): a count and an opening are never
--    below zero, as on the day itself, and an event keeps only its own kind's figures — the counted
--    and expected cash and the reason on a close, the opening on an opening, a recount and a carry.
--
-- app.day_closes and app.day_close_events are FORCE RLS and the migrator is RLS-subject: the repair
-- runs between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on both until commit — taken
-- first, together, in the order a close takes them (only the open days are read; the events table is
-- small, so the checks validate under the same lock).

LOCK TABLE app.day_closes, app.day_close_events IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.day_close_events'::regclass AND conname = 'chk_day_close_events_counted_cash'
  ) THEN
    ALTER TABLE app.day_close_events
      ADD CONSTRAINT chk_day_close_events_counted_cash CHECK (counted_cash >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.day_close_events'::regclass AND conname = 'chk_day_close_events_opening_cash'
  ) THEN
    ALTER TABLE app.day_close_events
      ADD CONSTRAINT chk_day_close_events_opening_cash CHECK (opening_cash >= 0) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.day_close_events'::regclass AND conname = 'chk_day_close_events_figures'
  ) THEN
    ALTER TABLE app.day_close_events
      ADD CONSTRAINT chk_day_close_events_figures CHECK (
        (
          kind IN ('closed', 'auto_closed')
          OR (counted_cash IS NULL AND expected_cash IS NULL AND difference_reason IS NULL)
        )
        AND (kind IN ('opened', 'recounted', 'carried') OR opening_cash IS NULL)
      ) NOT VALID;
  END IF;
END $$;
--> statement-breakpoint
ALTER TABLE app.day_close_events VALIDATE CONSTRAINT chk_day_close_events_counted_cash;
--> statement-breakpoint
ALTER TABLE app.day_close_events VALIDATE CONSTRAINT chk_day_close_events_opening_cash;
--> statement-breakpoint
ALTER TABLE app.day_close_events VALIDATE CONSTRAINT chk_day_close_events_figures;
--> statement-breakpoint

-- The `carried` line as the server's `carriedEventText` writes it: ₹ with Indian grouping
-- (₹1,00,000.00) and the ISO date of the close it came from.
CREATE OR REPLACE FUNCTION app.fn_day_close_carried_text_for_previous_release(
  counted NUMERIC,
  from_date DATE,
  was NUMERIC
) RETURNS TEXT
LANGUAGE plpgsql
STABLE
SET search_path = app, pg_catalog
AS $$
DECLARE
  amounts TEXT[] := ARRAY[]::TEXT[];
  whole TEXT;
  amount NUMERIC;
BEGIN
  FOREACH amount IN ARRAY ARRAY[counted, was] LOOP
    whole := trunc(amount)::BIGINT::TEXT;
    amounts := amounts || ('₹' || CASE
      WHEN length(whole) > 3
        THEN regexp_replace(left(whole, -3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(whole, 3)
      ELSE whole
    END || '.' || lpad(((amount * 100)::BIGINT % 100)::TEXT, 2, '0'));
  END LOOP;
  RETURN 'Opening ' || amounts[1] || ', carried from ' || to_char(from_date, 'YYYY-MM-DD')
    || ' (was ' || amounts[2] || ')';
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_day_close_carried_text_for_previous_release(NUMERIC, DATE, NUMERIC)
  OWNER TO clinozy_be_owner;
--> statement-breakpoint
-- The trigger runs as the release's own role and calls it: EXECUTE is revoked from PUBLIC by default
-- (20261010135529), so the roles that close a day get it, as 20261225110000 grants its function.
GRANT EXECUTE ON FUNCTION app.fn_day_close_carried_text_for_previous_release(NUMERIC, DATE, NUMERIC)
  TO clinozy_be_app, clinozy_be_maintenance;
--> statement-breakpoint

-- The previous release's close carries, and its reopen of a carried day re-carries, as this one does.
CREATE OR REPLACE FUNCTION app.fn_day_closes_carry_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
DECLARE
  -- Who wrote it, as this release attributes it: nobody for the hourly auto-close.
  writer BIGINT := CASE WHEN NEW.close_kind = 'auto' THEN NULL ELSE NEW.updated_by_user_id END;
  after_date DATE := NEW.close_date;
  next_day RECORD;
  held RECORD;
  last_close RECORD;
  reopener BIGINT;
BEGIN
  IF NEW.status = 'closed' THEN
    LOOP
      SELECT id, close_date, status INTO next_day
      FROM app.day_closes
      WHERE organization_id = NEW.organization_id
        AND branch_id = NEW.branch_id
        AND close_date > after_date
      ORDER BY close_date
      LIMIT 1;
      EXIT WHEN NOT FOUND OR next_day.status <> 'open';
      SELECT status, opening_source, opening_cash INTO held
      FROM app.day_closes
      WHERE id = next_day.id
      FOR UPDATE;
      EXIT WHEN NOT FOUND OR held.status <> 'open';
      after_date := next_day.close_date;
      CONTINUE WHEN held.opening_source <> 'carried' OR held.opening_cash = NEW.counted_cash;
      UPDATE app.day_closes
      SET opening_cash = NEW.counted_cash,
        updated_at = GREATEST(created_at, now()),
        updated_by_user_id = writer
      WHERE id = next_day.id;
      INSERT INTO app.day_close_events (
        public_id, organization_id, day_close_id, kind, text, opening_cash, membership_id,
        created_by_user_id, occurred_at
      )
      VALUES (
        'dce_' || substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 21),
        NEW.organization_id,
        next_day.id,
        'carried',
        app.fn_day_close_carried_text_for_previous_release(
          NEW.counted_cash, NEW.close_date, held.opening_cash
        ),
        NEW.counted_cash,
        NEW.closed_by_membership_id,
        writer,
        -- As this release writes a carry: the moment it lands, never before the day's opening.
        clock_timestamp()
      );
    END LOOP;
  ELSIF NEW.opening_source = 'carried' THEN
    SELECT counted_cash, close_date INTO last_close
    FROM app.day_closes
    WHERE organization_id = NEW.organization_id
      AND branch_id = NEW.branch_id
      AND status = 'closed'
      AND close_date < NEW.close_date
    ORDER BY close_date DESC
    LIMIT 1;
    IF FOUND AND last_close.counted_cash <> NEW.opening_cash THEN
      -- The reopener's membership, as this release's reopen names it on the line.
      SELECT id INTO reopener
      FROM tenancy.memberships
      WHERE organization_id = NEW.organization_id AND user_id = writer AND deleted_at IS NULL;
      UPDATE app.day_closes
      SET opening_cash = last_close.counted_cash,
        updated_at = GREATEST(created_at, now()),
        updated_by_user_id = writer
      WHERE id = NEW.id;
      INSERT INTO app.day_close_events (
        public_id, organization_id, day_close_id, kind, text, opening_cash, membership_id,
        created_by_user_id, occurred_at
      )
      VALUES (
        'dce_' || substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 21),
        NEW.organization_id,
        NEW.id,
        'carried',
        app.fn_day_close_carried_text_for_previous_release(
          last_close.counted_cash, last_close.close_date, NEW.opening_cash
        ),
        last_close.counted_cash,
        reopener,
        writer,
        clock_timestamp()
      );
    END IF;
  END IF;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_day_closes_carry_for_previous_release() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_day_closes_carry_for_previous_release ON app.day_closes;
--> statement-breakpoint
CREATE TRIGGER trg_day_closes_carry_for_previous_release
AFTER UPDATE OF status ON app.day_closes
FOR EACH ROW
WHEN (OLD.status IS DISTINCT FROM NEW.status)
EXECUTE FUNCTION app.fn_day_closes_carry_for_previous_release();
--> statement-breakpoint

ALTER TABLE app.day_closes NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_close_events NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE
  stale RECORD;
  repaired INTEGER := 0;
BEGIN
  FOR stale IN
    SELECT day.id, day.organization_id, day.opening_cash AS was, last_close.counted_cash AS counted,
      last_close.close_date AS from_date
    FROM app.day_closes AS day
    CROSS JOIN LATERAL (
      SELECT earlier.counted_cash, earlier.close_date, earlier.closed_at
      FROM app.day_closes AS earlier
      WHERE earlier.organization_id = day.organization_id
        AND earlier.branch_id = day.branch_id
        AND earlier.status = 'closed'
        AND earlier.close_date < day.close_date
      ORDER BY earlier.close_date DESC
      LIMIT 1
    ) AS last_close
    WHERE day.status = 'open'
      AND day.opening_source = 'carried'
      AND last_close.closed_at > GREATEST(
        day.created_at,
        (
          SELECT max(line.occurred_at)
          FROM app.day_close_events AS line
          WHERE line.day_close_id = day.id AND line.kind = 'carried'
        )
      )
      AND day.opening_cash <> last_close.counted_cash
    ORDER BY day.branch_id, day.close_date
  LOOP
    UPDATE app.day_closes
    SET opening_cash = stale.counted, updated_at = GREATEST(created_at, now()), updated_by_user_id = NULL
    WHERE id = stale.id;
    INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, opening_cash)
    VALUES (
      'dce_' || substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 21),
      stale.organization_id,
      stale.id,
      'carried',
      app.fn_day_close_carried_text_for_previous_release(stale.counted, stale.from_date, stale.was),
      stale.counted
    );
    repaired := repaired + 1;
  END LOOP;
  RAISE NOTICE 'open days whose carried opening follows a later close now: %', repaired;
END $$;
--> statement-breakpoint
ALTER TABLE app.day_close_events FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_closes FORCE ROW LEVEL SECURITY;
