-- Migration: validate_invoice_items_final_amount
-- Created: 2027-01-01T17:37:34.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 185, RC14): validates the check
-- 20270101173733_invoice_items_final_amount.sql added NOT VALID. One read of the table, in a
-- transaction of its own: VALIDATE takes SHARE UPDATE EXCLUSIVE, so lines are read and written
-- meanwhile. It cannot fail on old rows: every one of them holds null.
--
-- A re-run, or a database where it is validated already, changes nothing.

ALTER TABLE app.invoice_items
  VALIDATE CONSTRAINT chk_invoice_items_final_amount;
