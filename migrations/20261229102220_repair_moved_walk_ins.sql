
--
-- fix-lane-six-edge-cases (bug 37). A walk-in whose check-in was undone and that was then moved to
-- another day or time stayed a walk-in: the free times and the clash rules skip walk-ins, so it held no
-- time. A move makes it a planned booking now; this does the same for the ones moved before. One whose
-- time another booking holds stays as it is — the clinic has to move one of the two — so each row is
-- tried on its own; the deploy log says how many of each there were. A re-run changes nothing but a
-- row whose time has become free. A walk-in the previous release moves after this ran and before it
-- stops is not covered: the website offers no such move, and its next move puts it right.
--
-- app.appointments is FORCE RLS and the migrator is RLS-subject: the fill runs between NO FORCE and
-- FORCE, one transaction, ACCESS EXCLUSIVE on it until commit — deploy off-peak.

ALTER TABLE app.appointments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE
  moved_walk_in RECORD;
  repaired INTEGER := 0;
  clashing INTEGER := 0;
BEGIN
  FOR moved_walk_in IN
    SELECT id FROM app.appointments WHERE is_walk_in AND move_count > 0 ORDER BY id
  LOOP
    BEGIN
      UPDATE app.appointments
      SET is_walk_in = false, updated_at = GREATEST(now(), created_at)
      WHERE id = moved_walk_in.id;
      repaired := repaired + 1;
    EXCEPTION WHEN exclusion_violation THEN
      clashing := clashing + 1;
    END;
  END LOOP;
  RAISE NOTICE 'moved walk-ins: % hold their time now, % clash with another booking and stay',
    repaired, clashing;
END $$;
--> statement-breakpoint
ALTER TABLE app.appointments FORCE ROW LEVEL SECURITY;
