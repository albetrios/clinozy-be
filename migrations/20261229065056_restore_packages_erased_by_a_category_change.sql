-- Migration: restore_packages_erased_by_a_category_change
-- Created: 2026-12-29T06:50:56.343Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-bill-save-and-contact-form (bug 12, BF5, BF11). A discount, a new contact or changed lines on a
-- bill hard-deleted an unused package whose item had become a product or a consultation since the sale.
--
-- A line with an item and no package gets it back only when the records prove all of this:
-- - its item sells no sessions today, and the audit log, which reaches back past the sale, shows one
--   change of its category since and then a new discount or contact on the bill — the save that erased
--   it. Changed lines (`items`) after that category change prove nothing: they may have put the item,
--   already a product, on a line that sold something else;
-- - its sessions are known: the item has more than one and they did not change since the sale, no
--   extra-sessions offer may have applied, and no package that is gone had its sessions changed;
-- - nobody made it good: no credit note, no later purchase of the item by the patient, no session of
--   it done on no package, no changed sessions on another purchase of the patient.
-- It holds the item's sessions x the quantity, none used (one with a used session could not be
-- deleted), and ends at the bill's date + the item's days — or has no end, and is listed, when those
-- days, or the end date of a package that is gone, were changed since.
--
-- What looks erased and misses one of these is left as it is and, on a live bill, reported with a
-- NOTICE: the bill's and the line's public ids, and why. So are sessions a line got after its sale, when its item had changed
-- category: the same bug gave them to lines that sold none. A line whose item never sold sessions while
-- it was on the bill is neither restored nor reported; a consultation bill never sells any.
--
-- A re-run restores nothing twice. The tables are FORCE RLS and the migrator is RLS-subject: the
-- statement runs between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit —
-- deploy off-peak.

ALTER TABLE audit.logs NO FORCE ROW LEVEL SECURITY;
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
ALTER TABLE app.patient_treatments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

DO $$
DECLARE
  finding RECORD;
BEGIN
  FOR finding IN
    WITH entry AS MATERIALIZED (
      SELECT logs.organization_id, logs.action, logs.metadata, logs.created_at
      FROM audit.logs AS logs
      WHERE logs.action IN ('app.invoice.update', 'app.offering.update', 'app.patient_offering.update',
        'app.offer.update', 'app.offer.delete')
    ),
    item_change AS MATERIALIZED (
      SELECT entry.metadata ->> 'offering_public_id' AS public_id, entry.created_at,
        entry.metadata -> 'changed_fields' AS fields
      FROM entry WHERE entry.action = 'app.offering.update'
    ),
    bill_change AS MATERIALIZED (
      SELECT entry.metadata ->> 'invoice_public_id' AS public_id, entry.created_at,
        entry.metadata -> 'changed_fields' AS fields
      FROM entry
      WHERE entry.action = 'app.invoice.update'
        AND entry.metadata -> 'changed_fields' ?| ARRAY['items', 'overall_discount', 'contact_id']
    ),
    package_change AS MATERIALIZED (
      SELECT entry.organization_id, entry.created_at, entry.metadata -> 'changed_fields' AS fields,
        bought.patient_id, bought.id IS NULL AS is_gone
      FROM entry
      LEFT JOIN app.patient_offerings AS bought
        ON bought.public_id = entry.metadata ->> 'patient_offering_public_id'
      WHERE entry.action = 'app.patient_offering.update'
    ),
    offer_change AS MATERIALIZED (
      SELECT entry.organization_id, entry.created_at
      FROM entry
      WHERE (entry.action = 'app.offer.update'
          AND entry.metadata -> 'changed_fields' ?| ARRAY['kind', 'offering_ids'])
        OR (entry.action = 'app.offer.delete' AND NOT EXISTS (
          SELECT 1 FROM app.offers AS offer
          WHERE offer.public_id = entry.metadata ->> 'offer_public_id'
        ))
    ),
    line AS (
      SELECT item.id, item.public_id, item.organization_id, item.offering_id, item.quantity,
        item.created_at AS sold_at,
        invoice.id AS invoice_id, invoice.public_id AS invoice_public_id, invoice.contact_id,
        invoice.invoice_date, invoice.updated_at > item.created_at AS is_bill_changed,
        invoice.deleted_at, invoice.delete_reason, invoice.delete_note,
        offering.public_id AS offering_public_id, offering.sessions, offering.validity_days,
        offering.category IN ('treatment', 'package', 'lhr') AS sells_sessions,
        patient.id AS patient_id,
        EXISTS (
          SELECT 1 FROM audit.logs AS older
          WHERE older.organization_id = item.organization_id AND older.created_at <= item.created_at
        ) AS is_audited
      FROM app.invoice_items AS item
      JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
      JOIN app.offerings AS offering ON offering.id = item.offering_id
      LEFT JOIN LATERAL (
        SELECT file.id FROM app.patients AS file
        WHERE file.contact_id = invoice.contact_id
          AND file.organization_id = invoice.organization_id
        ORDER BY file.deleted_at IS NOT NULL, file.id DESC
        LIMIT 1
      ) AS patient ON true
      WHERE invoice.type = 'clinic'
        AND offering.updated_at > item.created_at
        AND NOT EXISTS (
          SELECT 1 FROM app.patient_offerings AS bought WHERE bought.invoice_item_id = item.id
        )
    ),
    suspect AS (
      SELECT line.*, category.first_at, category.changes, saves.has_items, saves.last_at
      FROM line
      CROSS JOIN LATERAL (
        SELECT count(*) AS changes, min(item_change.created_at) AS first_at,
          max(item_change.created_at) AS last_at
        FROM item_change
        WHERE item_change.public_id = line.offering_public_id
          AND item_change.created_at >= line.sold_at AND item_change.fields ? 'category'
      ) AS category
      CROSS JOIN LATERAL (
        SELECT count(*) AS changes, max(bill_change.created_at) AS last_at,
          COALESCE(bool_or(bill_change.fields ? 'items'), false) AS has_items,
          count(*) FILTER (WHERE bill_change.created_at <= category.last_at) AS before_last
        FROM bill_change
        WHERE bill_change.public_id = line.invoice_public_id
          AND bill_change.created_at >= category.first_at
      ) AS saves
      WHERE CASE
        WHEN NOT line.is_audited THEN
          line.is_bill_changed AND (saves.changes > 0 OR line.sessions > 1)
        WHEN line.sells_sessions THEN saves.before_last > 0
        ELSE saves.changes > 0
      END
    )
    SELECT suspect.*,
      LEAST(999, suspect.sessions * suspect.quantity) AS sessions_total,
      NOT EXISTS (
        SELECT 1 FROM item_change
        WHERE item_change.public_id = suspect.offering_public_id
          AND item_change.created_at >= suspect.sold_at AND item_change.fields ? 'validity_days'
      ) AND NOT EXISTS (
        SELECT 1 FROM package_change
        WHERE package_change.organization_id = suspect.organization_id AND package_change.is_gone
          AND package_change.created_at >= suspect.sold_at AND package_change.fields ? 'valid_until'
      ) AS is_end_known,
      CASE
        WHEN NOT suspect.is_audited THEN 'the audit log does not reach back to its sale'
        WHEN suspect.sells_sessions THEN 'its item sells sessions again'
        WHEN suspect.changes > 1 THEN 'its item changed category more than once'
        WHEN suspect.has_items THEN 'its lines were changed after its item changed category'
        WHEN suspect.sessions = 1 THEN 'its item is down as one session'
        WHEN EXISTS (
          SELECT 1 FROM item_change
          WHERE item_change.public_id = suspect.offering_public_id
            AND item_change.created_at >= suspect.sold_at AND item_change.fields ? 'sessions'
        ) THEN 'its item''s sessions changed since the sale'
        WHEN EXISTS (
          SELECT 1 FROM app.offer_offerings AS named
          JOIN app.offers AS offer ON offer.id = named.offer_id
          WHERE named.offering_id = suspect.offering_id AND offer.kind = 'extra'
            AND offer.created_at <= suspect.first_at
        ) OR EXISTS (
          SELECT 1 FROM offer_change
          WHERE offer_change.organization_id = suspect.organization_id
            AND offer_change.created_at >= suspect.sold_at
        ) THEN 'an extra-sessions offer may have applied'
        WHEN EXISTS (
          SELECT 1 FROM app.invoice_credit_notes AS note WHERE note.invoice_id = suspect.invoice_id
        ) THEN 'the bill has a credit note'
        WHEN EXISTS (
          SELECT 1 FROM app.invoice_items AS later
          JOIN app.invoices AS bill ON bill.id = later.invoice_id
          WHERE later.offering_id = suspect.offering_id AND later.created_at > suspect.sold_at
            AND bill.contact_id = suspect.contact_id AND bill.deleted_at IS NULL
        ) THEN 'the patient bought the item again since'
        WHEN EXISTS (
          SELECT 1 FROM app.patient_treatments AS done
          WHERE done.patient_id = suspect.patient_id AND done.offering_id = suspect.offering_id
            AND done.patient_offering_id IS NULL AND done.status = 'done'
            AND done.created_at >= suspect.sold_at
        ) THEN 'the patient had it done since, on no package'
        WHEN EXISTS (
          SELECT 1 FROM package_change
          WHERE package_change.organization_id = suspect.organization_id AND package_change.is_gone
            AND package_change.created_at BETWEEN suspect.sold_at AND suspect.last_at
            AND package_change.fields ? 'sessions_total'
        ) THEN 'sessions of a package that is gone were changed since the sale'
        WHEN EXISTS (
          SELECT 1 FROM package_change
          WHERE package_change.patient_id = suspect.patient_id
            AND package_change.created_at >= suspect.sold_at
            AND package_change.fields ? 'sessions_total'
        ) THEN 'sessions of another purchase of the patient were changed since'
        WHEN suspect.patient_id IS NULL THEN 'its contact has no patient file'
      END AS doubt
    FROM suspect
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
    END IF;
    IF finding.deleted_at IS NULL AND (finding.doubt IS NOT NULL OR NOT finding.is_end_known) THEN
      RAISE NOTICE 'left for a person: % % %', finding.invoice_public_id, finding.public_id,
        COALESCE(finding.doubt, 'came back without an end date: set it if it had one');
    END IF;
  END LOOP;

  FOR finding IN
    SELECT invoice.public_id AS invoice_public_id, item.public_id
    FROM app.patient_offerings AS bought
    JOIN app.invoice_items AS item ON item.id = bought.invoice_item_id
    JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
    JOIN app.offerings AS offering ON offering.id = bought.offering_id
    WHERE bought.deleted_at IS NULL
      AND bought.created_at > item.created_at
      AND EXISTS (
        SELECT 1 FROM audit.logs AS logs
        WHERE logs.action = 'app.offering.update'
          AND logs.metadata ->> 'offering_public_id' = offering.public_id
          AND logs.metadata -> 'changed_fields' ? 'category'
          AND logs.created_at BETWEEN item.created_at AND bought.created_at
      )
    ORDER BY bought.id
  LOOP
    RAISE NOTICE 'left for a person: % % %', finding.invoice_public_id, finding.public_id,
      'holds sessions given after its sale, when its item had changed category';
  END LOOP;
END $$;
--> statement-breakpoint

ALTER TABLE audit.logs FORCE ROW LEVEL SECURITY;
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
