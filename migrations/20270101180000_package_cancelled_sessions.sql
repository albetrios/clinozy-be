-- Migration: package_cancelled_sessions
-- Created: 2027-01-01T18:00:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 145, RC6, RC7): money given back for a package can
-- cancel the sessions that go with it. The package's sessions_total goes down by the number
-- cancelled (so a session on what is gone is refused by the guard that already keeps
-- sessions_used <= sessions_total) and its new sessions_cancelled count goes up; the credit note
-- that gave the money back keeps which package and how many, so taking the refund back (delete,
-- restore, reverse) gives them back or takes them again.
--
-- - app.patient_offerings: sessions_total may now be 0 (was 1..999) — a package whose every
--   session was cancelled or, PK6, lowered by staff to the none used; sessions_cancelled 0..999,
--   default 0.
-- - app.invoice_credit_notes: patient_offering_id (the package, composite key to the same
--   organization, ON DELETE SET NULL on that column alone — a bill line removed with its unused
--   package) and sessions_cancelled 0..999, default 0; a note that names a package cancels at
--   least one session.
-- - Defaults and nulls only: every row there today reads 0 / null and behaves as before; no money
--   column is touched (RC5). The previous release never writes the new columns and writes
--   sessions_total >= 1, so everything it writes passes the checks.
-- - Checks and the key are added NOT VALID; 20270101180002_validate_package_cancelled_sessions.sql
--   validates them; 20270101180001_package_cancelled_sessions_indexes.sql builds the index.
-- - RLS is unchanged (the organization GUC policies cover the new columns).
--
-- A re-run changes nothing.

ALTER TABLE app.patient_offerings
  ADD COLUMN IF NOT EXISTS sessions_cancelled SMALLINT NOT NULL DEFAULT 0;
--> statement-breakpoint

ALTER TABLE app.invoice_credit_notes
  ADD COLUMN IF NOT EXISTS patient_offering_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS sessions_cancelled SMALLINT NOT NULL DEFAULT 0;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.patient_offerings'::regclass
      AND conname = 'chk_patient_offerings_sessions_total'
      AND pg_get_constraintdef(oid) LIKE '%>= 0%'
  ) THEN
    ALTER TABLE app.patient_offerings DROP CONSTRAINT IF EXISTS chk_patient_offerings_sessions_total;
    ALTER TABLE app.patient_offerings
      ADD CONSTRAINT chk_patient_offerings_sessions_total
      CHECK (sessions_total >= 0 AND sessions_total <= 999) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.patient_offerings'::regclass
      AND conname = 'chk_patient_offerings_sessions_cancelled'
  ) THEN
    ALTER TABLE app.patient_offerings
      ADD CONSTRAINT chk_patient_offerings_sessions_cancelled
      CHECK (sessions_cancelled >= 0 AND sessions_cancelled <= 999) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.invoice_credit_notes'::regclass
      AND conname = 'chk_invoice_credit_notes_sessions_cancelled'
  ) THEN
    ALTER TABLE app.invoice_credit_notes
      ADD CONSTRAINT chk_invoice_credit_notes_sessions_cancelled
      CHECK (sessions_cancelled >= 0 AND sessions_cancelled <= 999) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.invoice_credit_notes'::regclass
      AND conname = 'chk_invoice_credit_notes_patient_offering_sessions'
  ) THEN
    ALTER TABLE app.invoice_credit_notes
      ADD CONSTRAINT chk_invoice_credit_notes_patient_offering_sessions
      CHECK (patient_offering_id IS NULL OR sessions_cancelled > 0) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.invoice_credit_notes'::regclass
      AND conname = 'invoice_credit_notes_patient_offering_fk'
  ) THEN
    ALTER TABLE app.invoice_credit_notes
      ADD CONSTRAINT invoice_credit_notes_patient_offering_fk
      FOREIGN KEY (organization_id, patient_offering_id)
      REFERENCES app.patient_offerings (organization_id, id)
      ON DELETE SET NULL (patient_offering_id) NOT VALID;
  END IF;
END;
$$;
