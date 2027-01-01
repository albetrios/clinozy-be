-- Migration: validate_payments_advance_payment
-- Created: 2027-01-01T19:00:02.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 151): validates the key
-- 20270101190000_payments_advance_payment.sql added NOT VALID. VALIDATE takes SHARE UPDATE
-- EXCLUSIVE, so payments are read and written meanwhile. It cannot fail on old rows: their
-- advance_payment_id is null.
--
-- A re-run, or a database where it is validated already, changes nothing.

ALTER TABLE app.payments
  VALIDATE CONSTRAINT payments_advance_payment_id_payments_id_fk;
