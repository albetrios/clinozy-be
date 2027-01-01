-- migration-transaction: none reason="CREATE INDEX CONCURRENTLY cannot run in a transaction"
-- Migration: medical_sale_returns_undo_indexes
-- Created: 2027-01-01T16:53:36.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 148, RC9): the indexes of the "Undo return" columns
-- 20270101165323_medical_sale_returns_undo.sql added — the undone returns (few), and who undid them
-- (the foreign key's SET NULL on a user's erasure). Both partial: only undone returns carry them.
--
-- Index-only and idempotent: a re-run changes nothing.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_medical_sale_returns_deleted_at
  ON app.medical_sale_returns (deleted_at)
  WHERE deleted_at IS NOT NULL;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_medical_sale_returns_deleted_by_user_id
  ON app.medical_sale_returns (deleted_by_user_id)
  WHERE deleted_by_user_id IS NOT NULL;
