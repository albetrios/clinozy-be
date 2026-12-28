-- Migration: patient_offerings_validity_days
-- Created: 2026-12-28T13:32:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-one-edge-cases (bugs 3 and 9). A package's end date follows its bill's date unless staff set
-- it by hand. Telling the two apart compared it with the service's validity days, which can change after
-- the sale; the package now keeps the days it was sold with. Then the packages the two bugs left wrong:
--
-- 1. A package that vanished: a price change on a bill whose service was deleted hard-deleted the
--    package (its service read as gone). A line gets it back when the audit log shows the service's
--    delete and then a change that re-planned the bill, and the service still sells what it sold: its
--    sessions x the quantity, none used (one with a used session could not be deleted).
-- 2. An end date left behind by a moved bill: where the audit log says the bill was changed, nobody set
--    the date by hand and the service kept its validity. It becomes the bill's date + the service's
--    days, or none.
-- 3. The new column, for each package whose end date is the bill's date + its service's days.
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the statements run
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.
-- The previous release writes no `validity_days`; the new one then compares with the service's.

ALTER TABLE app.patient_offerings ADD COLUMN IF NOT EXISTS validity_days INTEGER;
--> statement-breakpoint
ALTER TABLE app.patient_offerings DROP CONSTRAINT IF EXISTS chk_patient_offerings_validity_days;
--> statement-breakpoint
ALTER TABLE app.patient_offerings ADD CONSTRAINT chk_patient_offerings_validity_days
  CHECK (validity_days IS NULL OR validity_days BETWEEN 1 AND 1095) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.patient_offerings VALIDATE CONSTRAINT chk_patient_offerings_validity_days;
--> statement-breakpoint

ALTER TABLE audit.logs NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

WITH bill_change AS MATERIALIZED (
  SELECT logs.metadata ->> 'invoice_public_id' AS public_id, max(logs.created_at) AS changed_at
  FROM audit.logs AS logs
  WHERE logs.action = 'app.invoice.update'
    AND logs.metadata -> 'changed_fields' ?| ARRAY['items', 'overall_discount', 'contact_id']
  GROUP BY 1
),
service_delete AS MATERIALIZED (
  SELECT logs.metadata ->> 'offering_public_id' AS public_id, logs.created_at
  FROM audit.logs AS logs
  WHERE logs.action = 'app.offering.delete'
)
INSERT INTO app.patient_offerings (
  public_id, organization_id, patient_id, offering_id, invoice_item_id,
  sessions_total, sessions_used, valid_until, created_at, updated_at,
  deleted_at, delete_reason, delete_note
)
SELECT
  'poff_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 21),
  item.organization_id, patient.id, item.offering_id, item.id,
  LEAST(999, GREATEST(1, offering.sessions) * item.quantity), 0,
  CASE WHEN offering.validity_days > 0 THEN invoice.invoice_date + offering.validity_days END,
  item.created_at, GREATEST(now(), item.created_at),
  invoice.deleted_at, invoice.delete_reason, invoice.delete_note
FROM app.invoice_items AS item
JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
JOIN app.offerings AS offering ON offering.id = item.offering_id
JOIN bill_change ON bill_change.public_id = invoice.public_id
JOIN LATERAL (
  SELECT file.id FROM app.patients AS file
  WHERE file.contact_id = invoice.contact_id AND file.organization_id = invoice.organization_id
  ORDER BY file.deleted_at IS NOT NULL, file.id DESC
  LIMIT 1
) AS patient ON true
WHERE EXISTS (
    SELECT 1 FROM service_delete
    WHERE service_delete.public_id = offering.public_id
      AND service_delete.created_at BETWEEN item.created_at AND bill_change.changed_at
  )
  AND NOT EXISTS (
    SELECT 1 FROM audit.logs AS entry
    WHERE entry.action = 'app.offering.update'
      AND entry.metadata ->> 'offering_public_id' = offering.public_id
      AND entry.metadata -> 'changed_fields' ?| ARRAY['category', 'sessions']
      AND entry.created_at >= item.created_at
  )
  AND offering.category IN ('treatment', 'package', 'lhr')
  AND invoice.type <> 'medical'
  AND NOT EXISTS (
    SELECT 1 FROM app.patient_offerings AS bought WHERE bought.invoice_item_id = item.id
  );
--> statement-breakpoint

WITH entry AS MATERIALIZED (
  SELECT logs.action, logs.metadata, logs.created_at
  FROM audit.logs AS logs
  WHERE logs.action IN ('app.patient_offering.update', 'app.invoice.update', 'app.offering.update')
),
service_change AS (
  SELECT entry.metadata ->> 'offering_public_id' AS public_id, max(entry.created_at) AS changed_at
  FROM entry
  WHERE entry.action = 'app.offering.update' AND entry.metadata -> 'changed_fields' ? 'validity_days'
  GROUP BY 1
),
package AS (
  SELECT bought.id, bought.valid_until, invoice.invoice_date, offering.validity_days,
    bought.public_id IN (
      SELECT entry.metadata ->> 'patient_offering_public_id' FROM entry
      WHERE entry.action = 'app.patient_offering.update'
        AND entry.metadata -> 'changed_fields' ? 'valid_until'
        AND entry.metadata ->> 'patient_offering_public_id' IS NOT NULL
    ) AS set_by_hand,
    invoice.public_id IN (
      SELECT entry.metadata ->> 'invoice_public_id' FROM entry
      WHERE entry.action = 'app.invoice.update'
        AND entry.metadata -> 'changed_fields' ?| ARRAY['invoice_date', 'items']
        AND entry.metadata ->> 'invoice_public_id' IS NOT NULL
    ) AS bill_changed,
    COALESCE(service_change.changed_at > bought.created_at, false) AS service_changed
  FROM app.patient_offerings AS bought
  JOIN app.invoice_items AS item ON item.id = bought.invoice_item_id
  JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
  JOIN app.offerings AS offering ON offering.id = bought.offering_id
  LEFT JOIN service_change ON service_change.public_id = offering.public_id
  WHERE bought.deleted_at IS NULL
)
UPDATE app.patient_offerings AS bought
SET valid_until = CASE
      WHEN package.validity_days > 0 THEN package.invoice_date + package.validity_days
    END,
    updated_at = GREATEST(now(), bought.created_at)
FROM package
WHERE bought.id = package.id
  AND package.valid_until IS DISTINCT FROM CASE
      WHEN package.validity_days > 0 THEN package.invoice_date + package.validity_days
    END
  AND package.bill_changed AND NOT package.set_by_hand AND NOT package.service_changed;
--> statement-breakpoint

UPDATE app.patient_offerings AS bought
SET validity_days = offering.validity_days
FROM app.invoice_items AS item, app.invoices AS invoice, app.offerings AS offering
WHERE item.id = bought.invoice_item_id
  AND invoice.id = item.invoice_id
  AND offering.id = bought.offering_id
  AND bought.validity_days IS NULL
  AND offering.validity_days > 0
  AND bought.valid_until = invoice.invoice_date + offering.validity_days;
--> statement-breakpoint

ALTER TABLE audit.logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings FORCE ROW LEVEL SECURITY;
