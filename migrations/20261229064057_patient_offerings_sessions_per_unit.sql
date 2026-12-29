-- migration-safety: allow set_not_null_on_existing_column reason="the UPDATE just before, in the same transaction, fills every row, and the trigger fills every new one"
-- Migration: patient_offerings_sessions_per_unit
-- Created: 2026-12-29T06:40:57.379Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-bill-save-and-contact-form (bug 13, BF8). A package is what was sold with more than one session,
-- not what has more than one left, so one cut down to 1 stays a package. Each bought offering keeps the
-- sessions one unit of its bill line was sold with; times the line's quantity it says what was sold.
--
-- 1. The column, written by a trigger when a row is inserted or takes another offering: its sessions
--    over its line's quantity. So the previous release, which keeps writing during a deploy and after a
--    rollback, writes it right too. A discount writes the same offering again and staff change the
--    sessions alone: neither moves it.
-- 2. The rows already there, the highest of what the records show of their sale:
--    - the sessions they have over their line's quantity;
--    - the item's sessions, when the item sells sessions and has not changed since the sale — it was
--      not written since, or the audit log reaches back past the sale and names no such change;
--    - for one unit with 1 session whose sessions staff changed (audit log): the item's, at least 2.
--    A package cut to 1 that none of them shows reads as a single treatment, as before (BF6).
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the fill runs
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE app.patient_offerings ADD COLUMN IF NOT EXISTS sessions_per_unit SMALLINT;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.fn_patient_offerings_sessions_per_unit() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
DECLARE
  line_quantity integer;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.offering_id IS NOT DISTINCT FROM OLD.offering_id THEN
    RETURN NEW;
  END IF;
  SELECT item.quantity INTO line_quantity
  FROM app.invoice_items AS item
  WHERE item.id = NEW.invoice_item_id;
  NEW.sessions_per_unit := GREATEST(1, round(NEW.sessions_total::numeric / COALESCE(line_quantity, 1)));
  RETURN NEW;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_patient_offerings_sessions_per_unit() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_patient_offerings_sessions_per_unit ON app.patient_offerings;
--> statement-breakpoint
CREATE TRIGGER trg_patient_offerings_sessions_per_unit
BEFORE INSERT OR UPDATE OF offering_id ON app.patient_offerings
FOR EACH ROW EXECUTE FUNCTION app.fn_patient_offerings_sessions_per_unit();
--> statement-breakpoint

ALTER TABLE audit.logs NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

WITH item_change AS MATERIALIZED (
  SELECT logs.metadata ->> 'offering_public_id' AS public_id, max(logs.created_at) AS changed_at
  FROM audit.logs AS logs
  WHERE logs.action = 'app.offering.update'
    AND logs.metadata -> 'changed_fields' ?| ARRAY['category', 'sessions']
  GROUP BY 1
),
sessions_change AS MATERIALIZED (
  SELECT DISTINCT logs.metadata ->> 'patient_offering_public_id' AS public_id
  FROM audit.logs AS logs
  WHERE logs.action = 'app.patient_offering.update'
    AND logs.metadata -> 'changed_fields' ? 'sessions_total'
),
sale AS (
  SELECT bought.id, bought.sessions_total, item.quantity, offering.sessions AS item_sessions,
    offering.category IN ('treatment', 'package', 'lhr') AND (
      offering.updated_at <= item.created_at
      OR (
        EXISTS (
          SELECT 1 FROM audit.logs AS older
          WHERE older.organization_id = bought.organization_id
            AND older.created_at <= item.created_at
        )
        AND NOT EXISTS (
          SELECT 1 FROM item_change
          WHERE item_change.public_id = offering.public_id
            AND item_change.changed_at >= item.created_at
        )
      )
    ) AS item_unchanged,
    EXISTS (
      SELECT 1 FROM sessions_change WHERE sessions_change.public_id = bought.public_id
    ) AS sessions_changed
  FROM app.patient_offerings AS bought
  JOIN app.invoice_items AS item ON item.id = bought.invoice_item_id
  JOIN app.offerings AS offering ON offering.id = bought.offering_id
  WHERE bought.sessions_per_unit IS NULL
)
UPDATE app.patient_offerings AS bought
SET sessions_per_unit = GREATEST(
  1,
  round(sale.sessions_total::numeric / sale.quantity),
  CASE WHEN sale.item_unchanged THEN sale.item_sessions END,
  CASE
    WHEN sale.sessions_changed AND sale.sessions_total = 1 AND sale.quantity = 1
      THEN GREATEST(2, sale.item_sessions)
  END
)
FROM sale
WHERE sale.id = bought.id;
--> statement-breakpoint

ALTER TABLE audit.logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

ALTER TABLE app.patient_offerings DROP CONSTRAINT IF EXISTS chk_patient_offerings_sessions_per_unit;
--> statement-breakpoint
ALTER TABLE app.patient_offerings ADD CONSTRAINT chk_patient_offerings_sessions_per_unit
  CHECK (sessions_per_unit BETWEEN 1 AND 999) NOT VALID;
--> statement-breakpoint
ALTER TABLE app.patient_offerings VALIDATE CONSTRAINT chk_patient_offerings_sessions_per_unit;
--> statement-breakpoint
ALTER TABLE app.patient_offerings ALTER COLUMN sessions_per_unit SET NOT NULL;
