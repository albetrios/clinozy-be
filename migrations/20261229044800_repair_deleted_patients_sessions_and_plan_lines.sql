-- Migration: repair_deleted_patients_sessions_and_plan_lines
-- Created: 2026-12-29T04:48:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-four-edge-cases (bugs 20, 24, 25): the records those bugs left wrong. A statement changes only
-- what the records prove wrong; two plan lines that say different things are left for a person.
--
-- 1. Bug 20 — what a person bought, left on a deleted patient file while they have a live one: it moves to
--    the live file, as opening one does since.
-- 2. Bug 24 — two sessions of one bought package with the same number: the one recorded first keeps it, the
--    later one takes the lowest number no session of the package has.
-- 3. Bug 25 — a plan line saved twice by two adds at the same moment: the later one goes when it says
--    nothing the first does not (quantity, price, why, visit, check-in), nobody touched it since and no
--    bill names it.
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the statements run
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE app.patients NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_treatments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offering_suggestions NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE app.patient_offerings
SET patient_id = live_id, updated_at = GREATEST(now(), created_at)
FROM (
  SELECT bought_id, live_id
  FROM (SELECT id AS bought_id, patient_id AS gone_id FROM app.patient_offerings) AS bought
  JOIN (
    SELECT id AS gone_id, contact_id FROM app.patients WHERE deleted_at IS NOT NULL
  ) AS gone USING (gone_id)
  JOIN (
    SELECT id AS live_id, contact_id FROM app.patients WHERE deleted_at IS NULL
  ) AS live USING (contact_id)
) AS moves
WHERE id = bought_id;
--> statement-breakpoint
UPDATE app.patient_treatments
SET session_number = free_number::smallint, updated_at = GREATEST(now(), created_at)
FROM (
  WITH numbered AS (
    SELECT id AS session_id, patient_offering_id AS package_id, session_number AS taken_number,
           row_number() OVER (PARTITION BY patient_offering_id, session_number ORDER BY id) AS copy,
           count(*) OVER (PARTITION BY patient_offering_id) AS sessions
    FROM app.patient_treatments
    WHERE patient_offering_id IS NOT NULL
  ),
  repeated AS (
    SELECT session_id, package_id,
           row_number() OVER (PARTITION BY package_id ORDER BY session_id) AS place
    FROM numbered
    WHERE copy > 1
  ),
  candidates AS (
    SELECT package_id, taken_number
    FROM (SELECT DISTINCT package_id, sessions FROM numbered) AS packages
    CROSS JOIN LATERAL generate_series(1, sessions) AS series (taken_number)
  ),
  free AS (
    SELECT package_id, taken_number AS free_number,
           row_number() OVER (PARTITION BY package_id ORDER BY taken_number) AS place
    FROM (
      SELECT package_id, taken_number FROM candidates
      EXCEPT
      SELECT package_id, taken_number FROM numbered
    ) AS untaken
  )
  SELECT session_id, free_number FROM repeated JOIN free USING (package_id, place)
) AS renumbered
WHERE id = session_id;
--> statement-breakpoint
UPDATE app.patient_offering_suggestions
SET deleted_at = GREATEST(now(), created_at),
    delete_reason = 'duplicate',
    delete_note = 'Added twice at the same moment',
    updated_at = GREATEST(now(), created_at)
FROM (
  WITH held AS (
    SELECT id AS first_id, patient_id, offering_id, created_at AS first_at,
           quantity AS first_quantity, price AS first_price, reason AS first_reason,
           appointment_id AS first_visit, patient_check_in_id AS first_check_in
    FROM app.patient_offering_suggestions
    WHERE deleted_at IS NULL AND status IN ('planned', 'next_time', 'accepted')
  ),
  untouched AS (
    SELECT id AS line_id, patient_id, offering_id, created_at,
           quantity, price, reason, appointment_id, patient_check_in_id
    FROM app.patient_offering_suggestions
    WHERE deleted_at IS NULL AND status = 'planned' AND updated_at = created_at
      AND id NOT IN (
        SELECT patient_offering_suggestion_id FROM app.invoice_items
        WHERE patient_offering_suggestion_id IS NOT NULL
      )
  )
  SELECT DISTINCT line_id
  FROM untouched JOIN held USING (patient_id, offering_id)
  WHERE first_id < line_id
    AND created_at BETWEEN first_at - interval '10 seconds' AND first_at + interval '10 seconds'
    AND (first_quantity, first_price) IS NOT DISTINCT FROM (quantity, price)
    AND (reason IS NULL OR reason IS NOT DISTINCT FROM first_reason)
    AND (appointment_id IS NULL OR appointment_id IS NOT DISTINCT FROM first_visit)
    AND (patient_check_in_id IS NULL OR patient_check_in_id IS NOT DISTINCT FROM first_check_in)
) AS doubled
WHERE id = line_id;
--> statement-breakpoint
ALTER TABLE app.patients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_treatments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offering_suggestions FORCE ROW LEVEL SECURITY;
