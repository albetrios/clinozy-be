-- Migration: medical_sale_returns_undo
-- Created: 2027-01-01T16:53:23.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 148, RC9): "Undo return" takes back a medicine
-- return — its refund, its stock and the sale's returned mark together. The return row stays, marked
-- undone: when, by whom, why (mistake, wrong_mode, wrong_items, other) and a note (required for other).
--
-- - Nullable columns, no default: no row is rewritten or filled — every return there today is live.
-- - The foreign key and the checks are added NOT VALID; the rows already there are all null, and
--   20270101165337_validate_medical_sale_returns_undo.sql validates them in a transaction of its own.
-- - The previous release never writes these columns, so everything it writes passes the checks.
-- - RLS is unchanged (the organization GUC policy covers the new columns).
--
-- A re-run changes nothing.

ALTER TABLE app.medical_sale_returns
  ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ NULL,
  ADD COLUMN IF NOT EXISTS deleted_by_user_id BIGINT NULL,
  ADD COLUMN IF NOT EXISTS delete_reason VARCHAR(14) NULL,
  ADD COLUMN IF NOT EXISTS delete_note VARCHAR(280) NULL;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.medical_sale_returns'::regclass
      AND conname = 'medical_sale_returns_deleted_by_user_id_users_id_fk'
  ) THEN
    ALTER TABLE app.medical_sale_returns
      ADD CONSTRAINT medical_sale_returns_deleted_by_user_id_users_id_fk
      FOREIGN KEY (deleted_by_user_id) REFERENCES auth.users (id) ON DELETE SET NULL NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.medical_sale_returns'::regclass
      AND conname = 'chk_medical_sale_returns_delete_reason'
  ) THEN
    ALTER TABLE app.medical_sale_returns
      ADD CONSTRAINT chk_medical_sale_returns_delete_reason
      CHECK (delete_reason IN ('mistake', 'wrong_mode', 'wrong_items', 'other')) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.medical_sale_returns'::regclass
      AND conname = 'chk_medical_sale_returns_delete_reason_when_deleted'
  ) THEN
    ALTER TABLE app.medical_sale_returns
      ADD CONSTRAINT chk_medical_sale_returns_delete_reason_when_deleted
      CHECK ((deleted_at IS NULL) = (delete_reason IS NULL)) NOT VALID;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.medical_sale_returns'::regclass
      AND conname = 'chk_medical_sale_returns_delete_note_when_other'
  ) THEN
    ALTER TABLE app.medical_sale_returns
      ADD CONSTRAINT chk_medical_sale_returns_delete_note_when_other
      CHECK (delete_reason IS DISTINCT FROM 'other' OR delete_note IS NOT NULL) NOT VALID;
  END IF;
END;
$$;
