-- Migration: restore_packages_erased_by_a_category_change
-- Created: 2026-12-29T09:22:20.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-bill-save-and-contact-form (bug 12, BF5, BF11). A discount, a new contact or changed lines on a
-- bill hard-deleted an unused package whose item had become a product or a consultation since the sale.
--
-- A line with an item and no package gets it back only when the records prove all of this:
-- - its item sells no sessions today, and the audit log, which reaches back past the sale and holds the
--   item's last write, shows one change of its category since and then a new discount or contact on the
--   bill — the save that erased it. The log holds names of fields, not values, so another purchase of
--   the item, with no change of its category between the two, shows that it sold sessions. Changed lines (`items`) after that category change prove nothing: they may have put the item,
--   already a product, on a line that sold something else;
-- - its sessions are known: the item has more than one and they did not change since the sale, no
--   extra-sessions offer may have applied, and no package that is gone had its sessions changed;
-- - nobody made it good: no credit note, no later purchase of the item by the person, none of anything
--   that sells sessions after the category change, no session of it done on no package (on a deleted
--   file of theirs too), no changed sessions on another purchase of theirs.
-- It holds the item's sessions x the quantity, none used (one with a used session could not be
-- deleted), and ends at the bill's date + the item's days — or has no end, and is listed, when those
-- days, or the end date of a package that is gone, were changed since.
--
-- Each bill that gets a package back is named with a NOTICE. What looks erased and misses one of these
-- — the save that erased it may be missing from the log too — is left as it is and, on a live bill,
-- reported with a NOTICE: the bill's and the line's public ids. So are sessions a line got after its sale, when its item had changed
-- category: the same bug gave them to lines that sold none. A line whose item never sold sessions while
-- it was on the bill is neither restored nor reported; a consultation bill never sells any.
--
-- The audit log is read with what still waits in the audit outbox, or failed there.
--
-- The deploy log is public, so its NOTICEs name the bill and the line only. Why a line was left goes to
-- the database server's own log (RAISE LOG), which a deploy does not print.
--
-- Last, a guard for the release before this one: it still erases such a package while the containers
-- swap, and after a rollback. It is the only writer that deletes a package whose line stays with the
-- same item, so that one delete is skipped (docs/reference/data/migrations.md › Previous-release write
-- compatibility).
--
-- A re-run restores nothing twice. The tables are FORCE RLS and the migrator is RLS-subject: the
-- statement runs between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit —
-- every request that reads its organization waits, not billing alone: deploy off-peak. Measured with
-- 100,000 lines, 1,000 changed items and 20,000 lines to list: 3 to 5 s.


-- In the order the app touches them (a bill, its lines, their packages; the audit tables last), so a
-- save in flight waits for this file or this file for it, never each for the other.
ALTER TABLE tenancy.organizations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients NO FORCE ROW LEVEL SECURITY;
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
ALTER TABLE app.invoice_credit_notes NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_treatments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit.logs NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit.outbox NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- Every join here is on equal ids: hashing stays fast whatever the planner's statistics say, where a
-- loop over the audit entries of every row held the locks for minutes. This transaction only.
SET LOCAL enable_nestloop = off;
--> statement-breakpoint
SET LOCAL jit = off;
--> statement-breakpoint

DO $$
DECLARE
  finding RECORD;
BEGIN
  FOR finding IN
    WITH entry AS MATERIALIZED (
      SELECT logs.organization_id, logs.action, logs.metadata, logs.created_at
      FROM audit.logs AS logs
      WHERE logs.action IN ('app.invoice.update', 'app.patient_offering.update', 'app.offer.update', 'app.offer.delete',
        'app.offering.create', 'app.offering.update', 'app.offering.delete', 'app.offering.restore')
      UNION ALL
      SELECT organization.id, staged.action, staged.metadata, staged.created_at
      FROM audit.outbox AS staged
      JOIN tenancy.organizations AS organization
        ON organization.public_id = staged.organization_public_id
      WHERE staged.status <> 'PROCESSED' AND staged.action IN ('app.invoice.update', 'app.patient_offering.update', 'app.offer.update', 'app.offer.delete',
        'app.offering.create', 'app.offering.update', 'app.offering.delete', 'app.offering.restore')
    ),
    log_start AS MATERIALIZED (
      SELECT logs.organization_id, min(logs.created_at) AS created_at
      FROM audit.logs AS logs GROUP BY 1
    ),
    category_change AS MATERIALIZED (
      SELECT entry.metadata ->> 'offering_public_id' AS public_id, entry.created_at
      FROM entry
      WHERE entry.action = 'app.offering.update'
        AND entry.metadata -> 'changed_fields' ? 'category'
    ),
    bill_change AS MATERIALIZED (
      SELECT entry.metadata ->> 'invoice_public_id' AS public_id, entry.created_at,
        entry.metadata -> 'changed_fields' ? 'items' AS has_items
      FROM entry
      WHERE entry.action = 'app.invoice.update'
        AND entry.metadata -> 'changed_fields' ?| ARRAY['items', 'overall_discount', 'contact_id']
    ),
    bill_log AS MATERIALIZED (
      SELECT entry.metadata ->> 'invoice_public_id' AS public_id, max(entry.created_at) AS written_at
      FROM entry WHERE entry.action = 'app.invoice.update' GROUP BY 1
    ),
    item_log AS MATERIALIZED (
      SELECT entry.metadata ->> 'offering_public_id' AS public_id,
        max(entry.created_at) AS written_at,
        max(entry.created_at) FILTER (
          WHERE entry.metadata -> 'changed_fields' ? 'sessions'
        ) AS sessions_at,
        max(entry.created_at) FILTER (
          WHERE entry.metadata -> 'changed_fields' ? 'validity_days'
        ) AS validity_at
      FROM entry WHERE entry.action LIKE 'app.offering.%' GROUP BY 1
    ),
    package_change AS MATERIALIZED (
      SELECT entry.organization_id, entry.created_at, file.contact_id,
        entry.metadata -> 'changed_fields' ? 'sessions_total' AS has_sessions,
        entry.metadata -> 'changed_fields' ? 'valid_until' AS has_end
      FROM entry
      LEFT JOIN app.patient_offerings AS bought
        ON bought.public_id = entry.metadata ->> 'patient_offering_public_id'
      LEFT JOIN app.patients AS file ON file.id = bought.patient_id
      WHERE entry.action = 'app.patient_offering.update'
    ),
    gone_package AS MATERIALIZED (
      SELECT package_change.organization_id,
        max(package_change.created_at) FILTER (WHERE package_change.has_sessions) AS sessions_at,
        max(package_change.created_at) FILTER (WHERE package_change.has_end) AS end_at
      FROM package_change WHERE package_change.contact_id IS NULL GROUP BY 1
    ),
    other_package AS MATERIALIZED (
      SELECT package_change.contact_id, max(package_change.created_at) AS sessions_at
      FROM package_change WHERE package_change.has_sessions GROUP BY 1
    ),
    offer_log AS MATERIALIZED (
      SELECT entry.organization_id, max(entry.created_at) AS changed_at
      FROM entry
      LEFT JOIN app.offers AS offer ON offer.public_id = entry.metadata ->> 'offer_public_id'
      WHERE (entry.action = 'app.offer.update'
          AND entry.metadata -> 'changed_fields' ?| ARRAY['kind', 'offering_ids'])
        OR (entry.action = 'app.offer.delete' AND offer.id IS NULL)
      GROUP BY 1
    ),
    same_item AS MATERIALIZED (
      SELECT bill.contact_id, item.offering_id, max(item.created_at) AS bought_at
      FROM app.invoice_items AS item JOIN app.invoices AS bill ON bill.id = item.invoice_id
      WHERE bill.deleted_at IS NULL AND item.offering_id IS NOT NULL
      GROUP BY 1, 2
    ),
    any_sessions AS MATERIALIZED (
      SELECT bill.contact_id, max(item.created_at) AS bought_at
      FROM app.invoice_items AS item
      JOIN app.invoices AS bill ON bill.id = item.invoice_id
      JOIN app.offerings AS sold ON sold.id = item.offering_id
      LEFT JOIN app.patient_offerings AS bought ON bought.invoice_item_id = item.id
      WHERE bill.deleted_at IS NULL
        AND (bought.id IS NOT NULL OR sold.category IN ('treatment', 'package', 'lhr'))
      GROUP BY 1
    ),
    loose_session AS MATERIALIZED (
      SELECT file.contact_id, done.offering_id, max(done.created_at) AS done_at
      FROM app.patient_treatments AS done JOIN app.patients AS file ON file.id = done.patient_id
      WHERE done.patient_offering_id IS NULL AND done.status = 'done'
        AND done.offering_id IS NOT NULL
      GROUP BY 1, 2
    ),
    line AS MATERIALIZED (
      SELECT item.id, item.public_id, item.organization_id, item.offering_id, item.quantity,
        item.created_at AS sold_at,
        invoice.id AS invoice_id, invoice.public_id AS invoice_public_id, invoice.contact_id,
        invoice.invoice_date, invoice.updated_at > item.created_at AS is_bill_changed,
        invoice.updated_at AS bill_written_at,
        COALESCE(bill_log.written_at >= invoice.updated_at, false) AS is_bill_logged,
        invoice.deleted_at, invoice.delete_reason, invoice.delete_note,
        offering.public_id AS offering_public_id, offering.sessions, offering.validity_days,
        offering.category IN ('treatment', 'package', 'lhr') AS sells_sessions,
        log_start.created_at AS logged_from,
        COALESCE(log_start.created_at <= item.created_at, false) AS is_logged,
        COALESCE(item_log.written_at >= offering.updated_at, false) AS is_item_logged,
        COALESCE(item_log.sessions_at >= item.created_at, false) AS is_sessions_changed,
        COALESCE(item_log.validity_at >= item.created_at, false) AS is_validity_changed
      FROM app.invoice_items AS item
      JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
      JOIN app.offerings AS offering ON offering.id = item.offering_id
      LEFT JOIN app.patient_offerings AS bought ON bought.invoice_item_id = item.id
      LEFT JOIN log_start ON log_start.organization_id = item.organization_id
      LEFT JOIN item_log ON item_log.public_id = offering.public_id
      LEFT JOIN bill_log ON bill_log.public_id = invoice.public_id
      WHERE invoice.type = 'clinic' AND bought.id IS NULL
        AND offering.updated_at > item.created_at
    ),
    category AS MATERIALIZED (
      SELECT line.id,
        count(*) FILTER (WHERE category_change.created_at >= line.sold_at) AS changes,
        min(category_change.created_at) FILTER (
          WHERE category_change.created_at >= line.sold_at
        ) AS first_at,
        max(category_change.created_at) AS last_at,
        max(category_change.created_at) FILTER (
          WHERE category_change.created_at < line.sold_at
        ) AS before_sale_at
      FROM line JOIN category_change ON category_change.public_id = line.offering_public_id
      GROUP BY line.id
    ),
    saves AS MATERIALIZED (
      SELECT line.id, count(*) AS changes, bool_or(bill_change.has_items) AS has_items,
        count(*) FILTER (WHERE bill_change.created_at <= category.last_at) AS before_last
      FROM line
      JOIN category ON category.id = line.id
      JOIN bill_change ON bill_change.public_id = line.invoice_public_id
        AND bill_change.created_at >= category.first_at
      GROUP BY line.id
    ),
    suspect AS MATERIALIZED (
      SELECT line.*, category.first_at, category.changes, category.before_sale_at,
        saves.has_items, COALESCE(saves.changes, 0) AS saves, patient.id AS patient_id,
        sold_before.id IS NOT NULL AS is_sold_before
      FROM line
      LEFT JOIN category ON category.id = line.id
      LEFT JOIN saves ON saves.id = line.id
      LEFT JOIN LATERAL (
        SELECT file.id FROM app.patients AS file
        WHERE file.contact_id = line.contact_id AND file.organization_id = line.organization_id
        ORDER BY file.deleted_at IS NOT NULL, file.id DESC
        LIMIT 1
      ) AS patient ON true
      LEFT JOIN LATERAL (
        SELECT other.id FROM app.patient_offerings AS other
        WHERE other.offering_id = line.offering_id
          AND other.created_at < category.first_at AND other.created_at >= line.logged_from
          AND (category.before_sale_at IS NULL OR other.created_at > category.before_sale_at)
        LIMIT 1
      ) AS sold_before ON true
      WHERE CASE
        WHEN NOT line.is_logged OR NOT line.is_item_logged THEN
          line.is_bill_changed AND (saves.changes > 0 OR line.sessions > 1)
        WHEN line.sells_sessions
          THEN saves.before_last > 0 OR (category.changes > 1 AND sold_before.id IS NOT NULL)
        ELSE saves.changes > 0 OR (category.changes > 0 AND (sold_before.id IS NOT NULL
          OR (line.sessions > 1 AND NOT line.is_bill_logged
            AND line.bill_written_at > category.first_at)))
      END
    )
    SELECT suspect.*,
      LEAST(999, suspect.sessions * suspect.quantity) AS sessions_total,
      NOT suspect.is_validity_changed
        AND COALESCE(gone_package.end_at < suspect.sold_at, true) AS is_end_known,
      CASE
        WHEN NOT suspect.is_logged THEN 'the audit log does not reach back to its sale'
        WHEN NOT suspect.is_item_logged
          THEN 'its item was changed in a way the audit log does not show'
        WHEN suspect.sells_sessions THEN 'its item sells sessions again'
        WHEN suspect.changes > 1 THEN 'its item changed category more than once'
        WHEN suspect.saves = 0 THEN 'no save on record explains its missing package'
        WHEN suspect.has_items THEN 'its lines were changed after its item changed category'
        WHEN suspect.sessions = 1 THEN 'its item is down as one session'
        WHEN suspect.is_sessions_changed THEN 'its item''s sessions changed since the sale'
        WHEN offer_log.changed_at >= suspect.sold_at OR EXISTS (
          SELECT 1 FROM app.offer_offerings AS named
          JOIN app.offers AS offer ON offer.id = named.offer_id
          WHERE named.offering_id = suspect.offering_id AND offer.kind = 'extra'
            AND offer.created_at <= suspect.first_at
        ) THEN 'an extra-sessions offer may have applied'
        WHEN EXISTS (
          SELECT 1 FROM app.invoice_credit_notes AS note WHERE note.invoice_id = suspect.invoice_id
        ) THEN 'the bill has a credit note'
        WHEN same_item.bought_at > suspect.sold_at
          THEN 'the patient bought the item again since'
        WHEN any_sessions.bought_at >= suspect.first_at
          THEN 'the patient bought sessions of another item since'
        WHEN loose_session.done_at >= suspect.sold_at
          THEN 'the patient had it done since, on no package'
        WHEN gone_package.sessions_at >= suspect.sold_at
          THEN 'sessions of a package that is gone were changed since the sale'
        WHEN other_package.sessions_at >= suspect.sold_at
          THEN 'sessions of another purchase of the patient were changed since'
        WHEN NOT suspect.is_sold_before
          THEN 'nothing shows its item sold sessions before its category changed'
        WHEN suspect.patient_id IS NULL THEN 'its contact has no patient file'
      END AS doubt
    FROM suspect
    LEFT JOIN offer_log ON offer_log.organization_id = suspect.organization_id
    LEFT JOIN gone_package ON gone_package.organization_id = suspect.organization_id
    LEFT JOIN other_package ON other_package.contact_id = suspect.contact_id
    LEFT JOIN same_item ON same_item.contact_id = suspect.contact_id
      AND same_item.offering_id = suspect.offering_id
    LEFT JOIN any_sessions ON any_sessions.contact_id = suspect.contact_id
    LEFT JOIN loose_session ON loose_session.contact_id = suspect.contact_id
      AND loose_session.offering_id = suspect.offering_id
    ORDER BY suspect.id
  LOOP
    IF finding.doubt IS NULL THEN
      INSERT INTO app.patient_offerings (
        public_id, organization_id, patient_id, offering_id, invoice_item_id,
        sessions_total, sessions_used, valid_until, validity_days, created_at, updated_at,
        deleted_at, delete_reason, delete_note
      ) VALUES (
        'poff_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 21),
        finding.organization_id, finding.patient_id, finding.offering_id, finding.id,
        finding.sessions_total, 0,
        CASE WHEN finding.is_end_known AND finding.validity_days > 0
          THEN finding.invoice_date + finding.validity_days END,
        CASE WHEN finding.is_end_known THEN NULLIF(finding.validity_days, 0) END,
        finding.sold_at, GREATEST(now(), finding.sold_at),
        finding.deleted_at, finding.delete_reason, finding.delete_note
      );
      RAISE NOTICE 'package restored: % %', finding.invoice_public_id, finding.public_id;
    END IF;
    IF finding.deleted_at IS NULL AND (finding.doubt IS NOT NULL OR NOT finding.is_end_known) THEN
      RAISE NOTICE 'left for a person: % %', finding.invoice_public_id, finding.public_id;
      RAISE LOG 'why it was left: % % %', finding.invoice_public_id, finding.public_id,
        COALESCE(finding.doubt, 'came back without an end date: set it if it had one');
    END IF;
  END LOOP;

  FOR finding IN
    WITH category_change AS MATERIALIZED (
      SELECT logs.metadata ->> 'offering_public_id' AS public_id, logs.created_at
      FROM audit.logs AS logs
      WHERE logs.action = 'app.offering.update' AND logs.metadata -> 'changed_fields' ? 'category'
      UNION ALL
      SELECT staged.metadata ->> 'offering_public_id', staged.created_at
      FROM audit.outbox AS staged
      WHERE staged.status <> 'PROCESSED' AND staged.action = 'app.offering.update'
        AND staged.metadata -> 'changed_fields' ? 'category'
    )
    SELECT DISTINCT invoice.public_id AS invoice_public_id, item.public_id
    FROM app.patient_offerings AS bought
    JOIN app.invoice_items AS item ON item.id = bought.invoice_item_id
    JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
    JOIN app.offerings AS offering ON offering.id = bought.offering_id
    JOIN category_change ON category_change.public_id = offering.public_id
      AND category_change.created_at BETWEEN item.created_at AND bought.created_at
    WHERE bought.deleted_at IS NULL AND bought.created_at > item.created_at
    ORDER BY 1, 2
  LOOP
    RAISE NOTICE 'left for a person: % %', finding.invoice_public_id, finding.public_id;
    RAISE LOG 'why it was left: % % %', finding.invoice_public_id, finding.public_id,
      'holds sessions given after its sale, when its item had changed category';
  END LOOP;
END $$;
--> statement-breakpoint

CREATE OR REPLACE FUNCTION app.fn_patient_offerings_keep_sold_for_previous_release() RETURNS trigger
LANGUAGE plpgsql
SET search_path = app, pg_catalog
AS $$
BEGIN
  -- A cascade (its line, its clinic) runs inside another trigger and always goes through.
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF EXISTS (
    SELECT 1 FROM app.invoice_items AS item
    WHERE item.id = OLD.invoice_item_id AND item.offering_id = OLD.offering_id
  ) THEN
    RETURN NULL;
  END IF;
  RETURN OLD;
END;
$$;
--> statement-breakpoint
ALTER FUNCTION app.fn_patient_offerings_keep_sold_for_previous_release() OWNER TO clinozy_be_owner;
--> statement-breakpoint
DROP TRIGGER IF EXISTS trg_patient_offerings_keep_sold_for_previous_release ON app.patient_offerings;
--> statement-breakpoint
CREATE TRIGGER trg_patient_offerings_keep_sold_for_previous_release
BEFORE DELETE ON app.patient_offerings
FOR EACH ROW EXECUTE FUNCTION app.fn_patient_offerings_keep_sold_for_previous_release();
--> statement-breakpoint

ALTER TABLE audit.outbox FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE audit.logs FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE tenancy.organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients FORCE ROW LEVEL SECURITY;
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
ALTER TABLE app.invoice_credit_notes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_treatments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings FORCE ROW LEVEL SECURITY;
