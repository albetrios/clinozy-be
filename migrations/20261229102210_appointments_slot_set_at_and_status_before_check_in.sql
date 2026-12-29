-- migration-safety: allow set_not_null_on_existing_column reason="the column is filled by the UPDATE just before, in the same transaction, and a validated IS NOT NULL check lets SET NOT NULL skip its scan"

--
-- fix-lane-six-edge-cases (bugs 34 and 50). Three facts about a booking that nothing kept:
--
-- 1. slot_set_at — when it last took its time: a booking, a move of its day or start, a cancelled one
--    brought back. The Confirm, Has arrived and Rebook tasks count from it, so a note on the booking no
--    longer opens a finished one again. A booking never moved took its time when it was made; of a moved
--    one only the last change is known.
-- 2. status_before_check_in — what the undo of a check-in puts back (scheduled or confirmed). Null on a
--    visit checked in by the previous release: its undo then reads as not confirmed (a walk-in: confirmed).
-- 3. check_in_undone_at — when a mistaken check-in was undone: the person is awaited again, so a
--    finished Has arrived task may be asked again.
--
-- app.appointments is FORCE RLS and the migrator is RLS-subject: the fill runs between NO FORCE and
-- FORCE, one transaction, ACCESS EXCLUSIVE on it until commit — deploy off-peak. The previous release
-- writes none of them: its bookings take the default, its moves keep the old slot_set_at.

ALTER TABLE app.appointments ADD COLUMN IF NOT EXISTS slot_set_at TIMESTAMPTZ;
--> statement-breakpoint
ALTER TABLE app.appointments ADD COLUMN IF NOT EXISTS status_before_check_in VARCHAR(10);
--> statement-breakpoint
ALTER TABLE app.appointments ADD COLUMN IF NOT EXISTS check_in_undone_at TIMESTAMPTZ;
--> statement-breakpoint
ALTER TABLE app.appointments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE app.appointments
SET slot_set_at = CASE WHEN move_count = 0 THEN created_at ELSE updated_at END
WHERE slot_set_at IS NULL;
--> statement-breakpoint
ALTER TABLE app.appointments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.appointments ALTER COLUMN slot_set_at SET DEFAULT now();
--> statement-breakpoint
ALTER TABLE app.appointments DROP CONSTRAINT IF EXISTS chk_appointments_slot_set_at_not_null;
--> statement-breakpoint
ALTER TABLE app.appointments ADD CONSTRAINT chk_appointments_slot_set_at_not_null
  CHECK (slot_set_at IS NOT NULL) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.appointments VALIDATE CONSTRAINT chk_appointments_slot_set_at_not_null;
--> statement-breakpoint
ALTER TABLE app.appointments ALTER COLUMN slot_set_at SET NOT NULL;
--> statement-breakpoint
ALTER TABLE app.appointments DROP CONSTRAINT chk_appointments_slot_set_at_not_null;
--> statement-breakpoint
ALTER TABLE app.appointments DROP CONSTRAINT IF EXISTS chk_appointments_status_before_check_in;
--> statement-breakpoint
ALTER TABLE app.appointments ADD CONSTRAINT chk_appointments_status_before_check_in
  CHECK (status_before_check_in IN ('scheduled', 'confirmed')) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.appointments VALIDATE CONSTRAINT chk_appointments_status_before_check_in;
