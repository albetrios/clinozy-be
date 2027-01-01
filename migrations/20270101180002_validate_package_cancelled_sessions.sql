-- Migration: validate_package_cancelled_sessions
-- Created: 2027-01-01T18:00:02.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 145): validates the checks and the key
-- 20270101180000_package_cancelled_sessions.sql added NOT VALID. VALIDATE takes SHARE UPDATE
-- EXCLUSIVE, so packages and credit notes are read and written meanwhile. It cannot fail on old
-- rows: their sessions_total is 1..999 (the old check), sessions_cancelled 0 and
-- patient_offering_id null.
--
-- A re-run, or a database where they are validated already, changes nothing.

ALTER TABLE app.patient_offerings
  VALIDATE CONSTRAINT chk_patient_offerings_sessions_total;
--> statement-breakpoint
ALTER TABLE app.patient_offerings
  VALIDATE CONSTRAINT chk_patient_offerings_sessions_cancelled;
--> statement-breakpoint
ALTER TABLE app.invoice_credit_notes
  VALIDATE CONSTRAINT chk_invoice_credit_notes_sessions_cancelled;
--> statement-breakpoint
ALTER TABLE app.invoice_credit_notes
  VALIDATE CONSTRAINT chk_invoice_credit_notes_patient_offering_sessions;
--> statement-breakpoint
ALTER TABLE app.invoice_credit_notes
  VALIDATE CONSTRAINT invoice_credit_notes_patient_offering_fk;
