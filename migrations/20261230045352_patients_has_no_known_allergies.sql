-- Migration: patients_has_no_known_allergies
-- Created: 2026-12-30T04:53:52.200Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-patient-file-edge-cases (bug 69, PF11): an empty allergy list cannot say whether anybody asked.
-- One yes/no field on the patient file says somebody did and the patient has no known allergy — never
-- yes while the list holds an allergy.
--
-- - Every file already there reads no ("Not asked yet"): the default is a constant, so the column is
--   added without rewriting the table, and no row is filled.
-- - The check is added NOT VALID, then validated: one read of the table, which cannot fail.
-- - The previous release keeps writing the list alone while this deploys, and after a rollback: a trigger
--   clears the field when its write puts an allergy on a marked file, as the new release does itself.
--   Temporary — dropped with the other previous-release triggers (docs/reference/data/migrations.md).
--
-- A re-run changes nothing.

ALTER TABLE app.patients
  ADD COLUMN IF NOT EXISTS has_no_known_allergies BOOLEAN DEFAULT false NOT NULL;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.fn_patients_no_known_allergies_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  NEW.has_no_known_allergies := false;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_patients_no_known_allergies_for_previous_release() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_patients_no_known_allergies_for_previous_release ON app.patients;
--> statement-breakpoint
CREATE TRIGGER trg_patients_no_known_allergies_for_previous_release
BEFORE UPDATE OF allergies ON app.patients
FOR EACH ROW
WHEN (OLD.has_no_known_allergies AND NEW.has_no_known_allergies AND cardinality(NEW.allergies) > 0)
EXECUTE FUNCTION app.fn_patients_no_known_allergies_for_previous_release();
--> statement-breakpoint

ALTER TABLE app.patients DROP CONSTRAINT IF EXISTS chk_patients_has_no_known_allergies;
--> statement-breakpoint
ALTER TABLE app.patients ADD CONSTRAINT chk_patients_has_no_known_allergies
  CHECK (NOT has_no_known_allergies OR cardinality(allergies) = 0) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.patients VALIDATE CONSTRAINT chk_patients_has_no_known_allergies;
