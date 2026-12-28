-- Migration: repair_undone_and_moved_money
-- Created: 2026-12-28T13:33:00.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-lane-one-edge-cases (bugs 1, 8, 10, 27, 62): the records those bugs left wrong. The ledger
-- (app.payments) is the truth; the totals kept beside it follow it.
--
-- 1. Bug 10 — a refunded bill moved to another contact goes back to the one contact all its money is
--    from, with its packages; any other receipt of another contact (and its reversal) leaves the bill;
--    lines leave the plan rows of another patient, which are planned again; open pending credits of
--    another contact stop naming the bill.
-- 2. Bug 1 — an undo entry whose payment was deleted: it is deleted too while its day is not closed,
--    else its payment comes back while that day is not closed; with both days closed (their cash was
--    counted) the two stay as they are, and only the totals below are corrected.
-- 3. Bug 1 — the paid and refunded amounts of bills, stock purchases and medical orders, and the
--    settled amounts of pending credits, from their live payments: an undo entry takes off exactly what
--    its live payment adds, and nothing when that payment is gone. Never above what is owed in all.
-- 4. Bug 8 — a pending credit's state from the last payment that still settles it.
-- 5. Bug 62 — a deleted supplier or vendor who is owed money, or has an order waiting, comes back; when
--    a live one took the name, the purchase moves to that one.
-- 6. Bug 27 — a birth date typed with a two-digit year (0026): 2026, or 1926 when that is to come.
--
-- A re-run changes nothing. The tables are FORCE RLS and the migrator is RLS-subject: the statements run
-- between NO FORCE and FORCE, one transaction, ACCESS EXCLUSIVE on them until commit — deploy off-peak.

ALTER TABLE tenancy.organizations NO FORCE ROW LEVEL SECURITY;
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

WITH refunded AS (
  SELECT invoice.id AS invoice_id, invoice.organization_id, min(payment.contact_id) AS payer_id
  FROM app.invoices AS invoice
  JOIN app.payments AS payment ON payment.invoice_id = invoice.id AND payment.deleted_at IS NULL
  WHERE invoice.deleted_at IS NULL AND invoice.refunded_amount > 0 AND invoice.type <> 'medical'
  GROUP BY invoice.id, invoice.organization_id, invoice.contact_id
  HAVING count(DISTINCT payment.contact_id) = 1
    AND count(payment.contact_id) = count(*)
    AND min(payment.contact_id) IS DISTINCT FROM invoice.contact_id
),
moved AS (
  UPDATE app.invoices AS invoice
  SET contact_id = refunded.payer_id, updated_at = GREATEST(now(), invoice.created_at)
  FROM refunded
  WHERE invoice.id = refunded.invoice_id
    AND EXISTS (
      SELECT 1 FROM app.patients AS file
      WHERE file.contact_id = refunded.payer_id AND file.deleted_at IS NULL
    )
  RETURNING invoice.id, invoice.contact_id
)
UPDATE app.patient_offerings AS bought
SET patient_id = file.id, updated_at = GREATEST(now(), bought.created_at)
FROM moved
JOIN app.invoice_items AS item ON item.invoice_id = moved.id
JOIN app.patients AS file ON file.contact_id = moved.contact_id AND file.deleted_at IS NULL
WHERE bought.invoice_item_id = item.id;
--> statement-breakpoint

UPDATE app.payments AS payment
SET invoice_id = NULL, updated_at = GREATEST(now(), payment.created_at)
FROM app.invoices AS invoice
WHERE invoice.id = payment.invoice_id
  AND payment.deleted_at IS NULL
  AND payment.contact_id IS NOT NULL
  AND invoice.type <> 'medical'
  AND invoice.contact_id IS DISTINCT FROM payment.contact_id
  AND (
    payment.kind = 'receipt'
    OR EXISTS (
      SELECT 1 FROM app.payments AS undone
      WHERE undone.id = payment.reverses_payment_id AND undone.kind = 'receipt'
    )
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
    (array_agg(entry.kind ORDER BY entry.id DESC) FILTER (WHERE entry.settles))[1] AS last_kind
  FROM app.pending_credits AS credit
  LEFT JOIN entry ON entry.pending_credit_id = credit.id
  WHERE credit.deleted_at IS NULL
  GROUP BY credit.id
),
state AS (
  SELECT ledger.id, ledger.settled,
    CASE
      WHEN ledger.settled < credit.amount THEN 'open'
      WHEN ledger.last_kind = 'money_back' THEN 'got_back'
      WHEN ledger.last_kind = 'receipt' THEN 'used'
      ELSE 'given_back'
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

UPDATE app.medical_purchase_orders AS purchase
SET supplier_id = namesake.id, updated_at = GREATEST(now(), purchase.created_at)
FROM app.suppliers AS gone
JOIN app.suppliers AS namesake
  ON namesake.organization_id = gone.organization_id
  AND lower(namesake.name) = lower(gone.name) AND namesake.deleted_at IS NULL
WHERE gone.id = purchase.supplier_id AND gone.deleted_at IS NOT NULL
  AND purchase.deleted_at IS NULL AND (purchase.stage = 'ordered' OR purchase.due_amount > 0);
--> statement-breakpoint

UPDATE app.stock_purchases AS purchase
SET stock_vendor_id = namesake.id, updated_at = GREATEST(now(), purchase.created_at)
FROM app.stock_vendors AS gone
JOIN app.stock_vendors AS namesake
  ON namesake.organization_id = gone.organization_id
  AND lower(namesake.name) = lower(gone.name) AND namesake.deleted_at IS NULL
WHERE gone.id = purchase.stock_vendor_id AND gone.deleted_at IS NOT NULL
  AND purchase.deleted_at IS NULL AND purchase.due_amount > 0;
--> statement-breakpoint

UPDATE app.suppliers AS supplier
SET deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), supplier.created_at)
WHERE supplier.id IN (
  SELECT DISTINCT ON (gone.organization_id, lower(gone.name)) gone.id
  FROM app.suppliers AS gone
  JOIN app.medical_purchase_orders AS purchase ON purchase.supplier_id = gone.id
  WHERE gone.deleted_at IS NOT NULL AND purchase.deleted_at IS NULL
    AND (purchase.stage = 'ordered' OR purchase.due_amount > 0)
  ORDER BY gone.organization_id, lower(gone.name), gone.id DESC
);
--> statement-breakpoint

UPDATE app.stock_vendors AS vendor
SET deleted_at = NULL, delete_reason = NULL, delete_note = NULL,
    updated_at = GREATEST(now(), vendor.created_at)
WHERE vendor.id IN (
  SELECT DISTINCT ON (gone.organization_id, lower(gone.name)) gone.id
  FROM app.stock_vendors AS gone
  JOIN app.stock_purchases AS purchase ON purchase.stock_vendor_id = gone.id
  WHERE gone.deleted_at IS NOT NULL AND purchase.deleted_at IS NULL AND purchase.due_amount > 0
  ORDER BY gone.organization_id, lower(gone.name), gone.id DESC
);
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

ALTER TABLE tenancy.organizations FORCE ROW LEVEL SECURITY;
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
