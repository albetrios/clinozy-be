-- Migration: validate_invoices_gst_number
-- Created: 2026-12-30T08:18:51.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-day-close-and-bill-form (bug 76): validates the check that 20261230081818_invoices_gst_number.sql
-- added NOT VALID. One read of the table, in a transaction of its own: VALIDATE takes SHARE UPDATE
-- EXCLUSIVE, so bills are read and written meanwhile. It cannot fail on old rows: each was filled from
-- its branch, whose own check is the same and validated.
--
-- A re-run, or a database where the check is validated already, changes nothing.

ALTER TABLE app.invoices VALIDATE CONSTRAINT chk_invoices_gst_number;
