-- Migration: repair_deleted_patients_sessions_and_plan_lines
-- Created: 2026-12-29T04:48:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-four-edge-cases (bugs 20, 24, 25): the records those bugs left wrong. A statement changes only
-- what the records prove wrong; a plan line that needs a person's word is reported with a NOTICE and left.
--
-- 1. Bug 20 — what a person bought, left on a deleted patient file while they have a live one: it moves to
--    the live file, as opening one does since.
-- 2. Bug 24 — two sessions of one bought package with the same number: the one recorded first keeps it, the
--    later one takes the lowest number no session of the package has.
-- 3. Bug 25 — a plan line saved twice by two adds at the same moment: the later one goes when it says the
--    same, nobody touched it since and no bill names it (its `duplicate` delete can be undone).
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
UPDATE app.patient_offerings AS bought
SET patient_id = live.id,
    updated_at = GREATEST(now(), bought.created_at)
FROM app.patients AS gone, app.patients AS live
WHERE gone.id = bought.patient_id
  AND gone.deleted_at IS NOT NULL
  AND live.organization_id = gone.organization_id
  AND live.contact_id = gone.contact_id
  AND live.deleted_at IS NULL;
--> statement-breakpoint
WITH numbered AS (
  SELECT id, patient_offering_id, session_number,
         row_number() OVER (PARTITION BY patient_offering_id, session_number ORDER BY id) AS copy,
         count(*) OVER (PARTITION BY patient_offering_id) AS sessions
  FROM app.patient_treatments
  WHERE patient_offering_id IS NOT NULL
),
repeated AS (
  SELECT id, patient_offering_id,
         row_number() OVER (PARTITION BY patient_offering_id ORDER BY id) AS place
  FROM numbered
  WHERE copy > 1
),
free AS (
  SELECT package.patient_offering_id, candidate.session_number,
         row_number() OVER (
           PARTITION BY package.patient_offering_id ORDER BY candidate.session_number
         ) AS place
  FROM (SELECT DISTINCT patient_offering_id, sessions FROM numbered) AS package
  CROSS JOIN LATERAL generate_series(1, package.sessions) AS candidate (session_number)
  WHERE NOT EXISTS (
    SELECT 1 FROM numbered
    WHERE numbered.patient_offering_id = package.patient_offering_id
      AND numbered.session_number = candidate.session_number
  )
)
UPDATE app.patient_treatments AS session
SET session_number = free.session_number::smallint,
    updated_at = GREATEST(now(), session.created_at)
FROM repeated
JOIN free ON free.patient_offering_id = repeated.patient_offering_id AND free.place = repeated.place
WHERE session.id = repeated.id;
--> statement-breakpoint
UPDATE app.patient_offering_suggestions AS line
SET deleted_at = GREATEST(now(), line.created_at),
    delete_reason = 'duplicate',
    delete_note = 'Added twice at the same moment',
    updated_at = GREATEST(now(), line.created_at)
WHERE line.deleted_at IS NULL
  AND line.status = 'planned'
  AND line.updated_at = line.created_at
  AND NOT EXISTS (
    SELECT 1 FROM app.invoice_items AS item WHERE item.patient_offering_suggestion_id = line.id
  )
  AND EXISTS (
    SELECT 1 FROM app.patient_offering_suggestions AS first_line
    WHERE first_line.patient_id = line.patient_id
      AND first_line.offering_id = line.offering_id
      AND first_line.deleted_at IS NULL
      AND first_line.status IN ('planned', 'next_time', 'accepted')
      AND first_line.id < line.id
      AND line.created_at BETWEEN first_line.created_at - interval '10 seconds'
        AND first_line.created_at + interval '10 seconds'
      AND (first_line.status <> 'planned'
        OR (first_line.quantity, first_line.price) IS NOT DISTINCT FROM (line.quantity, line.price))
  );
--> statement-breakpoint
DO $$
DECLARE
  doubled record;
BEGIN
  FOR doubled IN
    SELECT patient.public_id AS patient, count(*) AS lines
    FROM app.patient_offering_suggestions AS line
    JOIN app.patients AS patient ON patient.id = line.patient_id
    WHERE line.deleted_at IS NULL AND line.status IN ('planned', 'next_time')
    GROUP BY patient.public_id, line.offering_id
    HAVING count(*) > 1
  LOOP
    RAISE NOTICE 'Patient % has % open plan lines for one service: a person decides which stays',
      doubled.patient, doubled.lines;
  END LOOP;
END
$$;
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
