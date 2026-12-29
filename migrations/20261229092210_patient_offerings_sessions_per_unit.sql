-- Migration: patient_offerings_sessions_per_unit
-- Created: 2026-12-29T09:22:10.000Z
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
--    NULL = not known: an old row whose records do not prove it. It is a package while it has more than
--    one session or its line more than one unit, and another quantity shares what it has, as before.
-- 2. The rows already there, from their bill, the price list and the audit log — with what still waits
--    in the audit outbox, or failed there:
--    - the log reaches back past the sale and names no change of the row's sessions: what it has over its
--      line's quantity, free sessions included (every other write of them is a sale or a quantity) —
--      unless that is no whole number, or less than an item unchanged since sells;
--    - an item that sells sessions and has not changed since the sale — not written since, or the log
--      reaches back past the sale, holds the item's last write and names no change of its category or
--      sessions: its sessions, which free sessions can only have raised. When the row has more than
--      that, only if staff raised it: the log names the change and no extra-sessions offer may apply;
--    - an item that changed, one unit now with 1 session: 2, when one change of its sessions by a
--      member is all the log holds since the sale, and no change of the bill's lines came after it —
--      nothing but a cut from more than one explains that 1;
--    - anything else, or records that contradict each other: NULL. An unclear row is never shown as a
--      package because of this fill (BF6).
--
-- A re-run looks again only at rows still NULL. The tables are FORCE RLS and the migrator is RLS-subject: the fill runs
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — every request that
-- reads its organization waits, not billing alone: deploy off-peak. Measured on a local database
-- with 100,000 bought rows, 1,000 changed items and 100,000 log rows: 15 to 17 s.

-- In the order the app touches them (a bill, its lines, their packages; the audit tables last), so a
-- save in flight waits for this file or this file for it, never each for the other.
ALTER TABLE tenancy.organizations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offers NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offer_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit.logs NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit.outbox NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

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


-- Every join here is on equal ids: hashing stays fast whatever the planner's statistics say, where a
-- loop over the audit entries of every row held the locks for minutes. This transaction only.
SET LOCAL enable_nestloop = off;
--> statement-breakpoint
SET LOCAL jit = off;
--> statement-breakpoint

WITH entry AS MATERIALIZED (
  SELECT logs.organization_id, logs.action, logs.metadata, logs.created_at,
    logs.actor_user_id IS NOT NULL AS by_member
  FROM audit.logs AS logs
  WHERE logs.action IN ('app.offering.create', 'app.offering.update', 'app.offering.delete',
    'app.offering.restore', 'app.patient_offering.update', 'app.invoice.update',
    'app.offer.update', 'app.offer.delete')
  UNION ALL
  SELECT organization.id, staged.action, staged.metadata, staged.created_at,
    staged.actor_user_public_id IS NOT NULL
  FROM audit.outbox AS staged
  JOIN tenancy.organizations AS organization
    ON organization.public_id = staged.organization_public_id
  WHERE staged.status <> 'PROCESSED' AND staged.action IN ('app.offering.create', 'app.offering.update', 'app.offering.delete',
    'app.offering.restore', 'app.patient_offering.update', 'app.invoice.update',
    'app.offer.update', 'app.offer.delete')
),
item_log AS MATERIALIZED (
  SELECT entry.metadata ->> 'offering_public_id' AS public_id,
    max(entry.created_at) AS written_at,
    max(entry.created_at) FILTER (
      WHERE entry.metadata -> 'changed_fields' ?| ARRAY['category', 'sessions']
    ) AS changed_at
  FROM entry WHERE entry.action LIKE 'app.offering.%'
  GROUP BY 1
),
sessions_log AS MATERIALIZED (
  SELECT entry.metadata ->> 'patient_offering_public_id' AS public_id,
    count(*) FILTER (WHERE entry.metadata -> 'changed_fields' ? 'sessions_total') AS changes,
    max(entry.created_at) FILTER (
      WHERE entry.metadata -> 'changed_fields' ? 'sessions_total'
    ) AS changed_at,
    bool_and(entry.by_member) AS by_member
  FROM entry WHERE entry.action = 'app.patient_offering.update'
  GROUP BY 1
),
lines_log AS MATERIALIZED (
  SELECT entry.metadata ->> 'invoice_public_id' AS public_id,
    max(entry.created_at) FILTER (
      WHERE entry.metadata -> 'changed_fields' ? 'items'
    ) AS changed_at
  FROM entry WHERE entry.action = 'app.invoice.update'
  GROUP BY 1
),
log_start AS MATERIALIZED (
  SELECT logs.organization_id, min(logs.created_at) AS created_at
  FROM audit.logs AS logs
  GROUP BY 1
),
offer_log AS MATERIALIZED (
  SELECT entry.organization_id, max(entry.created_at) AS changed_at
  FROM entry WHERE entry.action LIKE 'app.offer.%'
  GROUP BY 1
),
free_item AS MATERIALIZED (
  SELECT DISTINCT named.offering_id
  FROM app.offer_offerings AS named JOIN app.offers AS offer ON offer.id = named.offer_id
  WHERE offer.kind = 'extra'
),
sale AS (
  SELECT bought.id, bought.sessions_total, item.quantity, offering.sessions AS item_sessions,
    COALESCE(log_start.created_at <= item.created_at, false) AS is_logged,
    COALESCE(item_log.changed_at >= item.created_at, false) AS is_item_changed,
    offering.category IN ('treatment', 'package', 'lhr') AND (
      offering.updated_at <= item.created_at
      OR COALESCE(log_start.created_at <= item.created_at
        AND item_log.written_at >= offering.updated_at
        AND (item_log.changed_at IS NULL OR item_log.changed_at < item.created_at), false)
    ) AS is_item_unchanged,
    COALESCE(sessions_log.changes, 0) AS changes,
    COALESCE(sessions_log.by_member, false)
      AND bought.created_at = item.created_at
      AND (lines_log.changed_at IS NULL OR lines_log.changed_at < sessions_log.changed_at)
      AS is_last_word,
    free_item.offering_id IS NOT NULL
      OR COALESCE(offer_log.changed_at >= item.created_at, false) AS is_maybe_free
  FROM app.patient_offerings AS bought
  JOIN app.invoice_items AS item ON item.id = bought.invoice_item_id
  JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
  JOIN app.offerings AS offering ON offering.id = bought.offering_id
  LEFT JOIN log_start ON log_start.organization_id = bought.organization_id
  LEFT JOIN item_log ON item_log.public_id = offering.public_id
  LEFT JOIN sessions_log ON sessions_log.public_id = bought.public_id
  LEFT JOIN lines_log ON lines_log.public_id = invoice.public_id
  LEFT JOIN free_item ON free_item.offering_id = bought.offering_id
  LEFT JOIN offer_log ON offer_log.organization_id = bought.organization_id
  WHERE bought.sessions_per_unit IS NULL
)
UPDATE app.patient_offerings AS bought
SET sessions_per_unit = CASE
  WHEN sale.is_logged AND sale.changes = 0 THEN CASE
    WHEN sale.sessions_total % sale.quantity = 0
      AND NOT (sale.is_item_unchanged AND sale.sessions_total < sale.item_sessions * sale.quantity)
      THEN sale.sessions_total / sale.quantity
  END
  WHEN sale.is_item_unchanged THEN CASE
    WHEN sale.sessions_total <= sale.item_sessions * sale.quantity
      OR (sale.is_logged AND NOT sale.is_maybe_free) THEN sale.item_sessions
  END
  WHEN sale.changes = 1 AND sale.is_last_word AND sale.is_logged AND sale.is_item_changed
    AND sale.sessions_total = 1 AND sale.quantity = 1 THEN 2
END
FROM sale
WHERE sale.id = bought.id;
--> statement-breakpoint

ALTER TABLE audit.outbox FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit.logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offer_offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices FORCE ROW LEVEL SECURITY;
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
