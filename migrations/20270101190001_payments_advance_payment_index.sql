-- migration-transaction: none reason="CREATE INDEX CONCURRENTLY cannot run in a transaction"
-- Migration: payments_advance_payment_index
-- Created: 2027-01-01T19:00:01.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 151): the index of the advance a use-on-bill receipt
-- draws from (20270101190000_payments_advance_payment.sql) — what the key's RESTRICT check reads.
-- Partial: only such a receipt, or its reversal, carries one.
--
-- Index-only and idempotent: a re-run changes nothing.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_payments_advance_payment_id
  ON app.payments (advance_payment_id)
  WHERE advance_payment_id IS NOT NULL;
