-- migration-transaction: none reason="CREATE / DROP INDEX CONCURRENTLY cannot run in a transaction"
-- Migration: payments_live_reversal_unique
-- Created: 2027-01-01T16:53:22.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 155, RC12): a payment whose reversal was deleted may be
-- reversed again. The unique index on reverses_payment_id counted deleted reversals too, so a new one
-- could never be written. It now counts live ones only — still one live reversal per payment.
--
-- - The live unique index is built first, so a payment never has two live reversals meanwhile.
-- - The old unique index goes only once the live one is valid: a build that failed part-way leaves it
--   INVALID, and `IF NOT EXISTS` then skips it on a re-run — so the check before the drop stops the
--   file while the old index still holds. Drop the INVALID index (`DROP INDEX CONCURRENTLY IF EXISTS
--   app.idx_payments_live_reverses_payment_id`) and re-run.
-- - A plain index of the old name takes its place, so the foreign key's RESTRICT check (and a deleted
--   reversal's lookup) still has an index.
-- - The previous release keeps working: the new rule is looser, and it writes at most one reversal.
--
-- Index-only and idempotent: a re-run changes nothing.

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_live_reverses_payment_id
  ON app.payments (reverses_payment_id)
  WHERE reverses_payment_id IS NOT NULL AND deleted_at IS NULL;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_index
    WHERE indexrelid = to_regclass('app.idx_payments_live_reverses_payment_id')
      AND indisvalid
      AND indisready
  ) THEN
    RAISE EXCEPTION 'app.idx_payments_live_reverses_payment_id is missing or INVALID: the old unique index stays. Drop the invalid index (DROP INDEX CONCURRENTLY IF EXISTS app.idx_payments_live_reverses_payment_id) and re-run.';
  END IF;
END;
$$;
--> statement-breakpoint
DROP INDEX CONCURRENTLY IF EXISTS app.idx_payments_reverses_payment_id;
--> statement-breakpoint
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_reverses_payment_id
  ON app.payments (reverses_payment_id)
  WHERE reverses_payment_id IS NOT NULL;
