-- Migration: repair_undone_and_moved_money
-- Created: 2026-12-28T13:33:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-one-edge-cases (bugs 1, 8, 10, 27, 62): the records those bugs left wrong. The ledger
-- (app.payments) is the truth; the totals kept beside it follow it.
--
-- A statement changes only what the records prove wrong; what needs a person's word is reported with a
-- NOTICE at the end and left as it is.
--
-- 1. Bug 1 — an undo entry whose payment was deleted: it is deleted too while its day is not closed,
--    else its payment comes back while that day is not closed; with both days closed (their cash was
--    counted) the two stay as they are, and only the totals below are corrected. An undo entry whose
--    payment was moved since follows it.
-- 2. Bug 10 — a receipt of another contact leaves the bill and stays theirs, unless it was paid with a
--    credit or the bill holds a refund (reported: pay, refund, move is also how staff
--    correct a bill made for the wrong patient); lines leave the plan rows of another patient, which
--    are planned again; open pending credits of another contact stop naming the bill.
-- 3. Bug 1 — the paid and refunded amounts of bills, stock purchases and medical orders, and the
--    settled amounts of pending credits, from their live payments: an undo entry takes off exactly what
--    its live payment adds, and nothing when that payment is gone. Never above what is owed in all.
-- 4. Bug 8 — a pending credit's state, when no payment that settles it gives the state it has.
-- 5. Bug 62 — a deleted supplier or vendor who is owed money, or has an order waiting, comes back — as
--    "Name (old A1B2)" when another one has the name; two companies are never merged.
-- 6. Bug 27 — a date typed with a two-digit year (0026): 2026, or 1926 for a past date when that is to
--    come.
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the statements run
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE tenancy.organizations NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_treatments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_rep_visits NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offers NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.branch_holidays NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.contact_phones NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_reports NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_reviews NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_images NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_prescriptions NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.contacts NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_closes NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_credit_notes NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offering_suggestions NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.pending_credits NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.payments NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.suppliers NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_vendors NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_orders NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_purchases NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

UPDATE app.payments AS undo
SET deleted_at = GREATEST(now(), undo.created_at),
    delete_reason = 'other',
    delete_note = 'The payment it undid was deleted',
    updated_at = GREATEST(now(), undo.created_at)
FROM app.payments AS undone, tenancy.organizations AS organization
WHERE undone.id = undo.reverses_payment_id
  AND organization.id = undo.organization_id
  AND undo.deleted_at IS NULL
  AND undone.deleted_at IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM app.day_closes AS day
    WHERE day.branch_id = undo.branch_id AND day.status = 'closed'
      AND day.close_date = (undo.paid_at AT TIME ZONE organization.timezone)::date
  );
--> statement-breakpoint

WITH brought_back AS (
  UPDATE app.payments AS undone
  SET deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
      updated_at = GREATEST(now(), undone.created_at)
  FROM app.payments AS undo, tenancy.organizations AS organization
  WHERE undo.reverses_payment_id = undone.id
    AND organization.id = undone.organization_id
    AND undo.deleted_at IS NULL
    AND undone.deleted_at IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM app.day_closes AS day
      WHERE day.branch_id = undone.branch_id AND day.status = 'closed'
        AND day.close_date = (undone.paid_at AT TIME ZONE organization.timezone)::date
    )
  RETURNING undone.invoice_credit_note_id
)
UPDATE app.invoice_credit_notes AS note
SET deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), note.created_at)
FROM brought_back
WHERE note.id = brought_back.invoice_credit_note_id AND note.deleted_at IS NOT NULL;
--> statement-breakpoint

UPDATE app.payments AS undo
SET invoice_id = undone.invoice_id,
    contact_id = undone.contact_id,
    stock_purchase_id = undone.stock_purchase_id,
    medical_purchase_order_id = undone.medical_purchase_order_id,
    updated_at = GREATEST(now(), undo.created_at)
FROM app.payments AS undone
WHERE undone.id = undo.reverses_payment_id
  AND undo.deleted_at IS NULL
  AND undone.deleted_at IS NULL
  AND (undo.invoice_id, undo.contact_id, undo.stock_purchase_id, undo.medical_purchase_order_id)
    IS DISTINCT FROM (undone.invoice_id, undone.contact_id, undone.stock_purchase_id,
      undone.medical_purchase_order_id);
--> statement-breakpoint

UPDATE app.payments AS payment
SET invoice_id = NULL, updated_at = GREATEST(now(), payment.created_at)
FROM app.invoices AS invoice
WHERE invoice.id = payment.invoice_id
  AND payment.kind = 'receipt'
  AND payment.deleted_at IS NULL
  AND payment.contact_id IS NOT NULL
  AND payment.pending_credit_id IS NULL
  AND invoice.type <> 'medical'
  AND invoice.contact_id IS DISTINCT FROM payment.contact_id
  AND NOT EXISTS (
    SELECT 1 FROM app.payments AS undo
    WHERE undo.reverses_payment_id = payment.id AND undo.deleted_at IS NULL
  )
  AND NOT EXISTS (
    SELECT 1 FROM app.payments AS refund
    WHERE refund.invoice_id = invoice.id AND refund.kind = 'refund' AND refund.deleted_at IS NULL
  );
--> statement-breakpoint

WITH foreign_row AS (
  SELECT item.id AS item_id, plan_row.id AS plan_row_id
  FROM app.invoice_items AS item
  JOIN app.invoices AS invoice ON invoice.id = item.invoice_id
  JOIN app.patient_offering_suggestions AS plan_row
    ON plan_row.id = item.patient_offering_suggestion_id
  JOIN app.patients AS file ON file.id = plan_row.patient_id
  WHERE file.contact_id IS DISTINCT FROM invoice.contact_id
),
unlinked AS (
  UPDATE app.invoice_items AS item
  SET patient_offering_suggestion_id = NULL, updated_at = GREATEST(now(), item.created_at)
  FROM foreign_row
  WHERE item.id = foreign_row.item_id
  RETURNING foreign_row.plan_row_id
)
UPDATE app.patient_offering_suggestions AS plan_row
SET status = 'planned', updated_at = GREATEST(now(), plan_row.created_at)
FROM unlinked
WHERE plan_row.id = unlinked.plan_row_id
  AND plan_row.status = 'accepted'
  AND NOT EXISTS (
    SELECT 1 FROM app.invoice_items AS item
    JOIN app.invoices AS invoice ON invoice.id = item.invoice_id AND invoice.deleted_at IS NULL
    WHERE item.patient_offering_suggestion_id = plan_row.id
      AND item.id NOT IN (SELECT item_id FROM foreign_row)
  );
--> statement-breakpoint

UPDATE app.pending_credits AS credit
SET invoice_id = NULL, updated_at = GREATEST(now(), credit.created_at)
FROM app.invoices AS invoice
WHERE invoice.id = credit.invoice_id
  AND credit.status = 'open'
  AND invoice.type <> 'medical'
  AND credit.contact_id IS NOT NULL
  AND invoice.contact_id IS DISTINCT FROM credit.contact_id;
--> statement-breakpoint

WITH entry AS (
  SELECT payment.invoice_id,
    CASE WHEN payment.kind = 'reversal' THEN undone.kind ELSE payment.kind END AS kind,
    CASE WHEN payment.kind = 'reversal' THEN -undone.amount ELSE payment.amount END AS amount
  FROM app.payments AS payment
  LEFT JOIN app.payments AS undone
    ON undone.id = payment.reverses_payment_id AND undone.deleted_at IS NULL
  WHERE payment.invoice_id IS NOT NULL AND payment.deleted_at IS NULL
),
ledger AS (
  SELECT invoice.id,
    COALESCE(sum(CASE entry.kind WHEN 'receipt' THEN entry.amount WHEN 'refund' THEN -entry.amount END), 0) AS paid,
    COALESCE(sum(entry.amount) FILTER (WHERE entry.kind = 'refund'), 0) AS refunded
  FROM app.invoices AS invoice
  LEFT JOIN entry ON entry.invoice_id = invoice.id
  WHERE invoice.deleted_at IS NULL
  GROUP BY invoice.id
)
UPDATE app.invoices AS invoice
SET refunded_amount = ledger.refunded,
    paid_amount = LEAST(ledger.paid, invoice.total - ledger.refunded),
    updated_at = GREATEST(now(), invoice.created_at)
FROM ledger
WHERE ledger.id = invoice.id
  AND ledger.paid >= 0 AND ledger.refunded >= 0 AND ledger.refunded <= invoice.total
  AND (invoice.refunded_amount, invoice.paid_amount)
    IS DISTINCT FROM (ledger.refunded, LEAST(ledger.paid, invoice.total - ledger.refunded));
--> statement-breakpoint

WITH ledger AS (
  SELECT purchase.id,
    COALESCE(sum(CASE WHEN payment.kind = 'reversal' THEN -undone.amount ELSE payment.amount END), 0) AS paid
  FROM app.stock_purchases AS purchase
  LEFT JOIN app.payments AS payment
    ON payment.stock_purchase_id = purchase.id AND payment.deleted_at IS NULL
  LEFT JOIN app.payments AS undone
    ON undone.id = payment.reverses_payment_id AND undone.deleted_at IS NULL
  WHERE purchase.deleted_at IS NULL
  GROUP BY purchase.id
)
UPDATE app.stock_purchases AS purchase
SET paid_amount = LEAST(ledger.paid, purchase.bill_amount),
    updated_at = GREATEST(now(), purchase.created_at)
FROM ledger
WHERE ledger.id = purchase.id AND ledger.paid >= 0
  AND purchase.paid_amount IS DISTINCT FROM LEAST(ledger.paid, purchase.bill_amount);
--> statement-breakpoint

WITH ledger AS (
  SELECT purchase.id,
    COALESCE(sum(CASE WHEN payment.kind = 'reversal' THEN -undone.amount ELSE payment.amount END), 0) AS paid
  FROM app.medical_purchase_orders AS purchase
  LEFT JOIN app.payments AS payment
    ON payment.medical_purchase_order_id = purchase.id AND payment.deleted_at IS NULL
  LEFT JOIN app.payments AS undone
    ON undone.id = payment.reverses_payment_id AND undone.deleted_at IS NULL
  WHERE purchase.deleted_at IS NULL
  GROUP BY purchase.id
)
UPDATE app.medical_purchase_orders AS purchase
SET paid_amount = LEAST(ledger.paid, purchase.total - purchase.credited_amount),
    updated_at = GREATEST(now(), purchase.created_at)
FROM ledger
WHERE ledger.id = purchase.id AND ledger.paid >= 0
  AND purchase.paid_amount
    IS DISTINCT FROM LEAST(ledger.paid, purchase.total - purchase.credited_amount);
--> statement-breakpoint

WITH entry AS (
  SELECT payment.pending_credit_id, payment.id, payment.kind,
    CASE
      WHEN payment.kind <> 'reversal' THEN payment.amount
      WHEN undone.id IS NOT NULL THEN -undone.amount
      ELSE 0
    END AS amount,
    payment.kind <> 'reversal' AND NOT EXISTS (
      SELECT 1 FROM app.payments AS undo
      WHERE undo.reverses_payment_id = payment.id AND undo.deleted_at IS NULL
    ) AS settles
  FROM app.payments AS payment
  LEFT JOIN app.payments AS undone
    ON undone.id = payment.reverses_payment_id AND undone.deleted_at IS NULL
  WHERE payment.pending_credit_id IS NOT NULL AND payment.deleted_at IS NULL
),
ledger AS (
  SELECT credit.id,
    LEAST(COALESCE(sum(entry.amount), 0), credit.amount) AS settled,
    array_agg(
      CASE entry.kind WHEN 'money_back' THEN 'got_back' WHEN 'receipt' THEN 'used' ELSE 'given_back' END
      ORDER BY entry.id DESC
    ) FILTER (WHERE entry.settles) AS settled_as
  FROM app.pending_credits AS credit
  LEFT JOIN entry ON entry.pending_credit_id = credit.id
  WHERE credit.deleted_at IS NULL
  GROUP BY credit.id
),
state AS (
  SELECT ledger.id, ledger.settled,
    CASE
      WHEN ledger.settled < credit.amount THEN 'open'
      WHEN credit.status::text = ANY (ledger.settled_as) THEN credit.status::text
      ELSE COALESCE(ledger.settled_as[1], credit.status::text)
    END AS status
  FROM ledger JOIN app.pending_credits AS credit ON credit.id = ledger.id
  WHERE ledger.settled >= 0
)
UPDATE app.pending_credits AS credit
SET settled_amount = state.settled, status = state.status,
    updated_at = GREATEST(now(), credit.created_at)
FROM state
WHERE state.id = credit.id
  AND (credit.settled_amount, credit.status::text) IS DISTINCT FROM (state.settled, state.status);
--> statement-breakpoint

WITH owed AS (
  SELECT gone.id,
    row_number() OVER (PARTITION BY gone.organization_id, lower(gone.name) ORDER BY gone.id DESC) > 1
    OR EXISTS (
      SELECT 1 FROM app.suppliers AS namesake
      WHERE namesake.organization_id = gone.organization_id
        AND lower(namesake.name) = lower(gone.name) AND namesake.deleted_at IS NULL
    ) AS name_taken
  FROM app.suppliers AS gone
  WHERE gone.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM app.medical_purchase_orders AS purchase
      WHERE purchase.supplier_id = gone.id AND purchase.deleted_at IS NULL
        AND (purchase.stage = 'ordered' OR purchase.due_amount > 0)
    )
)
UPDATE app.suppliers AS party
SET name = CASE
      WHEN owed.name_taken THEN left(party.name, 108) || ' (old ' || upper(right(party.public_id, 4)) || ')'
      ELSE party.name
    END,
    deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), party.created_at)
FROM owed
WHERE owed.id = party.id;
--> statement-breakpoint

WITH owed AS (
  SELECT gone.id,
    row_number() OVER (PARTITION BY gone.organization_id, lower(gone.name) ORDER BY gone.id DESC) > 1
    OR EXISTS (
      SELECT 1 FROM app.stock_vendors AS namesake
      WHERE namesake.organization_id = gone.organization_id
        AND lower(namesake.name) = lower(gone.name) AND namesake.deleted_at IS NULL
    ) AS name_taken
  FROM app.stock_vendors AS gone
  WHERE gone.deleted_at IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM app.stock_purchases AS purchase
      WHERE purchase.stock_vendor_id = gone.id AND purchase.deleted_at IS NULL
        AND purchase.due_amount > 0
    )
)
UPDATE app.stock_vendors AS party
SET name = CASE
      WHEN owed.name_taken THEN left(party.name, 108) || ' (old ' || upper(right(party.public_id, 4)) || ')'
      ELSE party.name
    END,
    deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), party.created_at)
FROM owed
WHERE owed.id = party.id;
--> statement-breakpoint

UPDATE app.contacts AS contact
SET date_of_birth = CASE
      WHEN contact.date_of_birth + INTERVAL '2000 years' <= now()
        THEN (contact.date_of_birth + INTERVAL '2000 years')::date
      ELSE (contact.date_of_birth + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), contact.created_at)
WHERE contact.date_of_birth < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.patient_reports AS record
SET report_date = CASE
      WHEN record.report_date + INTERVAL '2000 years' <= now()
        THEN (record.report_date + INTERVAL '2000 years')::date
      ELSE (record.report_date + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.report_date < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.patient_reviews AS record
SET review_date = CASE
      WHEN record.review_date + INTERVAL '2000 years' <= now()
        THEN (record.review_date + INTERVAL '2000 years')::date
      ELSE (record.review_date + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.review_date < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.patient_images AS record
SET taken_on = CASE
      WHEN record.taken_on + INTERVAL '2000 years' <= now()
        THEN (record.taken_on + INTERVAL '2000 years')::date
      ELSE (record.taken_on + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.taken_on < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.patient_prescriptions AS record
SET prescription_date = CASE
      WHEN record.prescription_date + INTERVAL '2000 years' <= now()
        THEN (record.prescription_date + INTERVAL '2000 years')::date
      ELSE (record.prescription_date + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.prescription_date < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.patient_prescriptions AS record
SET follow_up_date = (record.follow_up_date + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.follow_up_date < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.patient_treatments AS record
SET performed_at = CASE
      WHEN record.performed_at + INTERVAL '2000 years' <= now()
        THEN (record.performed_at + INTERVAL '2000 years')
      ELSE (record.performed_at + INTERVAL '1900 years')
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.performed_at < TIMESTAMPTZ '0100-01-01 00:00:00+00';
--> statement-breakpoint

UPDATE app.stock_purchases AS record
SET purchase_date = CASE
      WHEN record.purchase_date + INTERVAL '2000 years' <= now()
        THEN (record.purchase_date + INTERVAL '2000 years')::date
      ELSE (record.purchase_date + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.purchase_date < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.medical_purchase_orders AS record
SET order_date = CASE
      WHEN record.order_date + INTERVAL '2000 years' <= now()
        THEN (record.order_date + INTERVAL '2000 years')::date
      ELSE (record.order_date + INTERVAL '1900 years')::date
    END,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.order_date < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.medical_rep_visits AS record
SET visit_date = (record.visit_date + INTERVAL '2000 years')::date,
    next_visit_on = (record.next_visit_on + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.visit_date < DATE '0100-01-01'
  AND (record.next_visit_on IS NULL OR record.next_visit_on < DATE '0100-01-01');
--> statement-breakpoint

UPDATE app.pending_credits AS record
SET settle_by = (record.settle_by + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.settle_by < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.offers AS record
SET starts_on = (record.starts_on + INTERVAL '2000 years')::date,
    ends_on = (record.ends_on + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE (record.starts_on < DATE '0100-01-01' OR record.starts_on IS NULL)
  AND (record.ends_on < DATE '0100-01-01' OR record.ends_on IS NULL)
  AND COALESCE(record.starts_on, record.ends_on) IS NOT NULL;
--> statement-breakpoint

UPDATE app.branch_holidays AS record
SET holiday_date = (record.holiday_date + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.holiday_date < DATE '0100-01-01'
  AND NOT EXISTS (
    SELECT 1 FROM app.branch_holidays AS same_day
    WHERE same_day.branch_id = record.branch_id AND same_day.deleted_at IS NULL
      AND same_day.holiday_date = (record.holiday_date + INTERVAL '2000 years')::date
  );
--> statement-breakpoint

UPDATE app.medicine_batches AS record
SET expiry_month = (record.expiry_month + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.expiry_month < DATE '0100-01-01';
--> statement-breakpoint

UPDATE app.medical_purchase_order_items AS record
SET expiry_month = (record.expiry_month + INTERVAL '2000 years')::date,
    updated_at = GREATEST(now(), record.created_at)
WHERE record.expiry_month < DATE '0100-01-01';
--> statement-breakpoint

DO $$
DECLARE
  finding RECORD;
BEGIN
  FOR finding IN
    SELECT invoice.public_id, 'holds money of another contact: it was refunded or paid by a credit' AS why
    FROM app.invoices AS invoice
    WHERE invoice.deleted_at IS NULL AND invoice.type <> 'medical'
      AND EXISTS (
        SELECT 1 FROM app.payments AS payment
        WHERE payment.invoice_id = invoice.id AND payment.deleted_at IS NULL
          AND payment.kind IN ('receipt', 'refund') AND payment.contact_id IS NOT NULL
          AND payment.contact_id IS DISTINCT FROM invoice.contact_id
          AND NOT EXISTS (
            SELECT 1 FROM app.payments AS undo
            WHERE undo.reverses_payment_id = payment.id AND undo.deleted_at IS NULL
          )
      )
    UNION ALL
    SELECT invoice.public_id, 'has a date outside 1900 to 2199'
    FROM app.invoices AS invoice
    WHERE invoice.deleted_at IS NULL
      AND invoice.invoice_date NOT BETWEEN DATE '1900-01-01' AND DATE '2199-12-31'
    UNION ALL
    SELECT invoice.public_id, 'was paid more than its total'
    FROM app.invoices AS invoice
    WHERE invoice.deleted_at IS NULL AND invoice.total < (
      SELECT sum(payment.amount) FROM app.payments AS payment
      WHERE payment.invoice_id = invoice.id AND payment.kind = 'receipt'
        AND payment.deleted_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM app.payments AS undo
          WHERE undo.reverses_payment_id = payment.id AND undo.deleted_at IS NULL
        )
    )
    UNION ALL
    SELECT COALESCE(purchase.public_id, medical_order.public_id), 'was paid more than its bill'
    FROM app.payments AS payment
    LEFT JOIN app.stock_purchases AS purchase
      ON purchase.id = payment.stock_purchase_id AND purchase.deleted_at IS NULL
    LEFT JOIN app.medical_purchase_orders AS medical_order
      ON medical_order.id = payment.medical_purchase_order_id AND medical_order.deleted_at IS NULL
    WHERE payment.kind = 'supplier_bill' AND payment.deleted_at IS NULL
      AND COALESCE(purchase.id, medical_order.id) IS NOT NULL
      AND NOT EXISTS (
        SELECT 1 FROM app.payments AS undo
        WHERE undo.reverses_payment_id = payment.id AND undo.deleted_at IS NULL
      )
    GROUP BY purchase.id, medical_order.id
    HAVING sum(payment.amount)
      > COALESCE(purchase.bill_amount, medical_order.total - medical_order.credited_amount)
    UNION ALL
    SELECT credit.public_id, 'was settled for more than its amount'
    FROM app.pending_credits AS credit
    WHERE credit.deleted_at IS NULL AND credit.amount < (
      SELECT sum(payment.amount) FROM app.payments AS payment
      WHERE payment.pending_credit_id = credit.id AND payment.kind <> 'reversal'
        AND payment.deleted_at IS NULL AND NOT EXISTS (
          SELECT 1 FROM app.payments AS undo
          WHERE undo.reverses_payment_id = payment.id AND undo.deleted_at IS NULL
        )
    )
  LOOP
    RAISE NOTICE 'left for a person: % %', finding.public_id, finding.why;
  END LOOP;
END $$;
--> statement-breakpoint

ALTER TABLE tenancy.organizations FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_treatments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_rep_visits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.offers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.branch_holidays FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_order_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.contact_phones FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_reports FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_reviews FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_images FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_prescriptions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.contacts FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patients FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.day_closes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoices FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_items FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.invoice_credit_notes FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offerings FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.patient_offering_suggestions FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.pending_credits FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.payments FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.suppliers FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_vendors FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.medical_purchase_orders FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE app.stock_purchases FORCE ROW LEVEL SECURITY;
