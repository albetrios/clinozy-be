-- Migration: payments_advance_payment
-- Created: 2027-01-01T19:00:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 151, RC11): an advance (a receipt with no bill) is
-- used on a later bill in one request — a `give` credit from the advance (source_payment_id) used on
-- the bill by a receipt paid by `credit`. That receipt now names the advance it draws from, so
-- taking the use back (delete, reverse) gives the advance back, and bringing it back (restore, a
-- deleted reversal) takes it again.
--
-- - app.payments.advance_payment_id: the advance a use-on-bill receipt draws from (its reversal
--   carries it too); null on every other payment. Key to app.payments(id), ON DELETE RESTRICT, as
--   the other payment links.
-- - Nullable, no default: every row there today reads null and behaves as before; no money column
--   is touched. The previous release never writes it.
-- - The key is added NOT VALID; 20270101190002_validate_payments_advance_payment.sql validates it;
--   20270101190001_payments_advance_payment_index.sql builds its index.
-- - RLS is unchanged (the organization GUC policies cover the new column).
--
-- A re-run changes nothing.

ALTER TABLE app.payments
  ADD COLUMN IF NOT EXISTS advance_payment_id BIGINT NULL;
--> statement-breakpoint

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'app.payments'::regclass
      AND conname = 'payments_advance_payment_id_payments_id_fk'
  ) THEN
    ALTER TABLE app.payments
      ADD CONSTRAINT payments_advance_payment_id_payments_id_fk
      FOREIGN KEY (advance_payment_id) REFERENCES app.payments (id)
      ON DELETE RESTRICT NOT VALID;
  END IF;
END;
$$;
