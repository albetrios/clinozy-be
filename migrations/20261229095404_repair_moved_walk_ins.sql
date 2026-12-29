
--
-- fix-lane-six-edge-cases (bug 37). A walk-in whose check-in was undone and that was then moved to
-- another day or time stayed a walk-in: the free times and the clash rules skip walk-ins, so it held no
-- time. A move makes it a planned booking now; this does the same for the ones moved before. One whose
-- time another booking holds stays as it is — the clinic has to move one of the two — so each row is
-- tried on its own. A re-run changes nothing.
--
-- app.appointments is FORCE RLS and the migrator is RLS-subject: the fill runs between NO FORCE and
-- FORCE, one transaction, ACCESS EXCLUSIVE on it until commit — deploy off-peak.

ALTER TABLE app.appointments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
DO $$
DECLARE
  moved_walk_in RECORD;
BEGIN
  FOR moved_walk_in IN
    SELECT id FROM app.appointments WHERE is_walk_in AND move_count > 0 ORDER BY id
  LOOP
    BEGIN
      UPDATE app.appointments
      SET is_walk_in = false, updated_at = GREATEST(now(), created_at)
      WHERE id = moved_walk_in.id;
    EXCEPTION WHEN exclusion_violation THEN
      NULL;
    END;
  END LOOP;
END $$;
--> statement-breakpoint
ALTER TABLE app.appointments FORCE ROW LEVEL SECURITY;
