-- Migration: validate_patients_has_no_known_allergies
-- Created: 2026-12-30T05:38:51.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-patient-file-edge-cases (bug 69, PF21): validates the check that
-- 20261230045352_patients_has_no_known_allergies.sql added NOT VALID. One read of the table, in a
-- transaction of its own: VALIDATE takes SHARE UPDATE EXCLUSIVE, so patients are read and written
-- meanwhile. It cannot fail on old rows: every file starts at no.
--
-- A re-run, or a database where the check is validated already, changes nothing.

ALTER TABLE app.patients VALIDATE CONSTRAINT chk_patients_has_no_known_allergies;
