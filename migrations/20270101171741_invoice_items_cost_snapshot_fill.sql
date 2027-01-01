-- migration-transaction: none reason="the fill commits after every batch, so no lock is held for the whole fill"
-- Migration: invoice_items_cost_snapshot_fill
-- Created: 2027-01-01T17:17:41.000Z
-- Reference: docs/reference/data/migrations.md
--
-- fix-refunds-credits-and-package-changes (bug 207, RC16): fills the cost that
-- 20270101171738_invoice_items_cost_snapshot.sql added on the old medicine lines — today's batch pack
-- rate and the medicine's units per pack: nothing shown moves at deploy, and no money column is
-- touched (RC5). The cost at the real sale time cannot be recovered.
--
-- - In batches of 5,000 lines, keyed on `id`, each in a transaction of its own (COMMIT between them):
--   a batch holds row locks on its own lines only, for milliseconds; a sale, a bill or a stock read
--   or write waits for one batch at most, never the whole fill, and no statement nears a timeout.
-- - Row-level security: app.invoice_items, app.medicine_batches and app.medicines are FORCE RLS. A
--   hosted migrator holds BYPASSRLS (docs/reference/security/rls-architecture.md), so the fill reads
--   and writes them with no change to FORCE and no table lock beyond the UPDATE's own. A local
--   migrator is RLS-subject: there, and only there, each batch lifts FORCE on the three tables and
--   puts it back before its COMMIT (docs/reference/data/migrations.md › "A fill runs as data") — an
--   ACCESS EXCLUSIVE lock for one batch, on a developer's or a test database.
-- - A batch that meets the session's lock timeout or a deadlock (a bill edit holding one of its
--   lines) rolls back alone and is tried again, up to 5 times with a growing pause (this lane has
--   no runner retry); only then does the file fail, and a re-run finishes what is left.
-- - Readers fall back to today's values while `units_per_pack` is null, so a fill that ends after
--   the rollout starts shows the same figures meanwhile.
--
-- Idempotent: only medicine lines still without `units_per_pack` are filled, so a re-run changes
-- nothing that is filled and fills what is not — safe at any time. A medicine line the previous
-- release writes after this file runs (the rollout, a rollback) takes its cost from
-- `trg_invoice_items_cost_for_previous_release` (20270101171740, created before this fill).

DO $$
DECLARE
  rls_subject BOOLEAN := NOT EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = current_user AND (rolbypassrls OR rolsuper)
  );
  last_id BIGINT := 0;
  batch_last_id BIGINT;
  tries INT := 0;
BEGIN
  LOOP
    BEGIN
    IF rls_subject THEN
      ALTER TABLE app.medicines NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE app.medicine_batches NO FORCE ROW LEVEL SECURITY;
      ALTER TABLE app.invoice_items NO FORCE ROW LEVEL SECURITY;
    END IF;

    WITH batch AS (
      SELECT item.id
      FROM app.invoice_items AS item
      WHERE item.id > last_id
        AND item.medicine_id IS NOT NULL
        AND item.units_per_pack IS NULL
      ORDER BY item.id
      LIMIT 5000
    ),
    filled AS (
      UPDATE app.invoice_items AS item
      SET
        purchase_rate = (
          SELECT stock_batch.purchase_rate FROM app.medicine_batches AS stock_batch
          WHERE stock_batch.id = item.medicine_batch_id
        ),
        units_per_pack = medicine.units_per_pack
      FROM batch, app.medicines AS medicine
      WHERE item.id = batch.id
        AND medicine.id = item.medicine_id
        AND item.units_per_pack IS NULL
    )
    SELECT max(batch.id) INTO batch_last_id FROM batch;

    IF rls_subject THEN
      ALTER TABLE app.invoice_items FORCE ROW LEVEL SECURITY;
      ALTER TABLE app.medicine_batches FORCE ROW LEVEL SECURITY;
      ALTER TABLE app.medicines FORCE ROW LEVEL SECURITY;
    END IF;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      -- The batch (and any FORCE lift) rolled back whole; wait and try the same batch again
      tries := tries + 1;
      IF tries > 5 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(tries);
      CONTINUE;
    END;
    COMMIT;
    tries := 0;

    EXIT WHEN batch_last_id IS NULL;
    last_id := batch_last_id;
  END LOOP;
END;
$$;
