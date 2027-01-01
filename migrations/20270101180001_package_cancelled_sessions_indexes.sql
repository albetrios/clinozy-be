-- migration-transaction: none reason="CREATE INDEX CONCURRENTLY cannot run in a transaction"
-- Migration: package_cancelled_sessions_indexes
-- Created: 2027-01-01T18:00:01.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 145): the index of the credit notes' package key
-- 20270101180000_package_cancelled_sessions.sql added — what the key's SET NULL reads when a bill
-- line's unused package is removed. Partial: only a note that cancelled sessions carries one.
--
-- Index-only and idempotent: a re-run changes nothing.

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_invoice_credit_notes_organization_patient_offering
  ON app.invoice_credit_notes (organization_id, patient_offering_id)
  WHERE patient_offering_id IS NOT NULL;
