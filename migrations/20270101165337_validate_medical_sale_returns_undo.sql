-- Migration: validate_medical_sale_returns_undo
-- Created: 2027-01-01T16:53:37.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 148, RC9): validates the foreign key and the checks
-- 20270101165323_medical_sale_returns_undo.sql added NOT VALID. One read of the table, in a transaction
-- of its own: VALIDATE takes SHARE UPDATE EXCLUSIVE, so returns are read and written meanwhile. It
-- cannot fail on old rows: every return there before holds nulls.
--
-- A re-run, or a database where they are validated already, changes nothing.

ALTER TABLE app.medical_sale_returns
  VALIDATE CONSTRAINT medical_sale_returns_deleted_by_user_id_users_id_fk;
--> statement-breakpoint
ALTER TABLE app.medical_sale_returns
  VALIDATE CONSTRAINT chk_medical_sale_returns_delete_reason;
--> statement-breakpoint
ALTER TABLE app.medical_sale_returns
  VALIDATE CONSTRAINT chk_medical_sale_returns_delete_reason_when_deleted;
--> statement-breakpoint
ALTER TABLE app.medical_sale_returns
  VALIDATE CONSTRAINT chk_medical_sale_returns_delete_note_when_other;
