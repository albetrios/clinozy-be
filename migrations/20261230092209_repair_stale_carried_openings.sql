-- Migration: repair_stale_carried_openings
-- Created: 2026-12-30T09:22:09.572Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-day-close-and-bill-form (bug 77, DC19). A day started with a carried opening before the day
-- before it was closed kept the older close's count: the previous release never carried a later
-- close forward. This release carries every close to the later open days whose opening was carried
-- (`carryCountedCash`), and a reopen takes the count it missed, so only days still open when it
-- deploys can hold such an opening. Each one takes the count of the last closed day before it — only
-- when that close came after the day's opening was last set (its start, or its last `carried` line),
-- so a day whose later close was reopened since keeps the count it carried, as the release does —
-- with a `carried` event worded as the release words it. A closed day is never changed: its cash was
-- counted (a reopen re-reads it). A recounted opening is never changed. A re-run changes nothing.
--
-- app.day_closes and app.day_close_events are FORCE RLS and the migrator is RLS-subject: the repair
-- runs between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on both until commit (only the
-- open days are read) — deploy off-peak.

ALTER TABLE app.day_closes NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_close_events NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE
  stale RECORD;
  amounts TEXT[];
  whole TEXT;
  amount NUMERIC;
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
    -- The amounts as the server's `rupees()` writes them: ₹ and Indian grouping (₹1,00,000.00).
    amounts := ARRAY[]::TEXT[];
    FOREACH amount IN ARRAY ARRAY[stale.counted, stale.was] LOOP
      whole := trunc(amount)::BIGINT::TEXT;
      amounts := amounts || ('₹' || CASE
        WHEN length(whole) > 3
          THEN regexp_replace(left(whole, -3), '(\d)(?=(\d\d)+$)', '\1,', 'g') || ',' || right(whole, 3)
        ELSE whole
      END || '.' || lpad(((amount * 100)::BIGINT % 100)::TEXT, 2, '0'));
    END LOOP;
    UPDATE app.day_closes
    SET opening_cash = stale.counted, updated_at = GREATEST(created_at, now()), updated_by_user_id = NULL
    WHERE id = stale.id;
    INSERT INTO app.day_close_events (public_id, organization_id, day_close_id, kind, text, opening_cash)
    VALUES (
      'dce_' || substr(replace(gen_random_uuid()::TEXT, '-', ''), 1, 21),
      stale.organization_id,
      stale.id,
      'carried',
      'Opening ' || amounts[1] || ', carried from ' || to_char(stale.from_date, 'YYYY-MM-DD') || ' (was ' || amounts[2] || ')',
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
