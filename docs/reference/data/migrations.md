# SQL migrations (clinozy-be)

How schema changes ship, how CI guards them, and how to validate **rollback** without applying destructive DDL in production.

---

## Layout

| Path | Role |
| ---- | ---- |
| `migrations/*.sql` | Ordered, forward-only SQL applied by `pnpm db:migrate` |
| `src/domains/**/<resource>.schema.ts` | Drizzle definitions — must stay aligned with migrations |
| `src/scripts/validators/migration/lint-migrations.ts` | CI gate (`pnpm db:migrate:lint`) — destructive DDL, RLS, naming |

See **be-db-migration-maintainer** skill and [data-lifecycle-deletion.md](../data/data-lifecycle-deletion.md) when retention or `deleted_at` changes.

### Source of truth — no Drizzle Kit snapshot in `migrations/`

The authoritative migration set is the hand-written, **timestamp-named** `migrations/*.sql` files, applied by `pnpm db:migrate` (`src/infrastructure/database/migration/migrate.ts`) and recorded in the `public.schema_migrations` table. Drizzle Kit's snapshot/journal (`meta/_journal.json`, `*_snapshot.json`) are **not** part of this — they use a sequential `0000`/`0001` index that collides when two developers branch in parallel, which is the exact problem the timestamp prefix avoids.

`drizzle.config.ts` therefore points `out` at `./drizzle/` (gitignored scratch). `pnpm db:generate` is a **drafting aid only**: it writes a full diff there; copy what you need into a `pnpm db:migrate:new <slug>` file and discard the scratch output. Never commit a `migrations/meta/` folder, and never apply from `./drizzle/`.

---

## Migration filename ordering

Each up migration file is named `YYYYMMDDHHMMSS_snake_case.sql`. The **14-digit prefix is a real UTC wall-clock timestamp** (`YYYYMMDDHHMMSS`), not a counter. Using the actual time of day means two developers branching off the same dev tip naturally land on different prefixes and avoid the trivial merge conflict that comes from sequential `_000001 / _000002` suffixes.

- Applied migrations are recorded in `public.schema_migrations` by **filename** — never rename merged files. Renaming makes the runner treat the file as a new migration and re-apply it in environments that already had it.
- The prefix must be **strictly greater** than every existing up migration (`pnpm db:migrate:lint` enforces monotonic order).
- Historical mixes (e.g. `202502*` early schema, then `202605*` with `_000001` counter suffixes) are valid; ordering is by prefix only. Leave existing files alone.
- **Do not** rely on `date -u +%Y%m%d000001` or any other counter pattern — that re-introduces the merge-conflict problem. Use the generator below.

**Create a new migration (preferred):**

```bash
pnpm db:migrate:new add_my_table
# → creates migrations/<YYYYMMDDHHMMSS>_add_my_table.sql with a header template
```

**Inspect the next prefix without creating a file:**

```bash
pnpm db:migrate:next-prefix add_my_table
# → prints current max, next prefix, and example filename
```

Both helpers share the same logic: the prefix is always the real UTC `YYYYMMDDHHMMSS` wall clock — there is no counter/increment fallback. Monotonic ordering is enforced separately by `pnpm db:migrate:lint`. Author SQL in the generated file and run the lint.

---

## Forward apply (local / CI)

```bash
pnpm db:migrate:lint   # safety rules
pnpm db:migrate        # apply pending files
pnpm db:migrate:dry-run  # print SQL without applying (when debugging)
```

CI and `pnpm verify:base` run migrate against ephemeral Postgres before API smoke tests.

### Connection URL — direct (non-pooler) only

The runner serializes the whole migration run behind a session-level `pg_advisory_lock` so two concurrent deploys cannot double-apply a file. That lock is only meaningful on a connection pinned to a single Postgres backend, so `pnpm db:migrate` **fails fast** when `DATABASE_MIGRATION_URL` (or the `DATABASE_URL` fallback) is a transaction-mode pooler — a `-pooler` host or `?pgbouncer=true`. Point `DATABASE_MIGRATION_URL` at the **direct** database host (Neon's non-pooler endpoint); only `DATABASE_URL` used by the API/worker runtime should use the pooled endpoint.

---

### Lock and statement timeouts

A DDL statement waiting for a lock holds its place in that table's lock queue, so every later query
on the table queues behind it — an outage for as long as the wait. The runner
([`migration-lock-timeout.ts`](../../../src/infrastructure/database/migration/migration-lock-timeout.ts))
therefore bounds every migration:

| Lane | `lock_timeout` | `statement_timeout` | On a lock timeout (SQLSTATE 55P03) or a deadlock (40P01) |
| ---- | -------------- | ------------------- | ---------------------------------- |
| Transactional (default) | 5 s (`SET LOCAL`) | 5 min (`SET LOCAL`) | the file rolls back and is retried, 3 attempts in all, 3 s apart |
| Non-transactional (`CREATE INDEX CONCURRENTLY`) | 5 s (session) | none — long index builds block no writes | the run fails; drop the INVALID index and re-run |

A file that locks several tables in turn can deadlock with a request that holds one of them and
wants another: Postgres aborts one side (SQLSTATE 40P01), and when that side is the migration, its
transaction has rolled back and the runner retries the file like a lock timeout. Take a file's locks
in the order the application touches the tables (a record before the uploads it reads, an order
before its lines) so the request, not the migration, rarely has to wait — the retry covers the paths
that go the other way.

A migration that genuinely needs longer than 5 minutes inside its transaction is a backfill too big
for one transaction or a table rewrite the lint should have caught — split it, or move the long part to
the non-transactional lane. Pinned by `migration-lock-timeout.unit.test.ts` and,
against a real held lock, `migration-lock-timeout.db.unit.test.ts`.

## Non-transactional migrations (`CREATE INDEX CONCURRENTLY`)

By default the runner wraps **each migration file in a single transaction** — DML and most DDL apply atomically and roll back automatically on a mid-file error. A few statements cannot run inside a transaction, most importantly `CREATE INDEX CONCURRENTLY`, which is the zero-downtime way to add an index: plain `CREATE INDEX` takes a `SHARE` lock that **blocks all writes** for the build duration (minutes on a large high-write table such as `audit.logs`).

Opt a migration into the non-transactional lane with a header in the first 20 lines, and separate **every** statement with `--> statement-breakpoint` so the runner sends each one to Postgres independently:

```sql
-- migration-transaction: none reason="CREATE INDEX CONCURRENTLY cannot run inside a transaction"

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_audit_logs_org_created_id
  ON audit.logs (organization_id, created_at, id);
--> statement-breakpoint

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_notifications_user_created_id
  ON notify.notifications (user_id, created_at, id);
```

Rules and guardrails (enforced by `pnpm db:migrate:lint`):

- **`CREATE INDEX CONCURRENTLY` requires** the `migration-transaction: none` header — otherwise it would fail at apply time inside the wrapping transaction (`concurrent_index_requires_non_transactional`, **non-overridable**).
- **Separate every statement with `--> statement-breakpoint`.** The runner sends each breakpoint segment as one command; two statements in a segment form an implicit transaction, and `CREATE INDEX CONCURRENTLY` cannot run inside one. The linter flags a segment that holds more than one statement (`non_transactional_statements_need_breakpoints`, **non-overridable**).
- **Every statement must be idempotent** (`IF NOT EXISTS`). There is no enclosing transaction, so a statement that fails mid-file is not rolled back; re-running `pnpm db:migrate` re-executes the file from the top.
- **One concern per file.** Keep non-transactional migrations to index DDL only; put DML and constraint changes in separate (transactional) migrations.
- **The one exception: a batched fill.** A fill too large to hold a table's locks for its whole run goes in a non-transactional file of its own, as one `DO` block that fills a few thousand rows per batch, keyed on `id`, and `COMMIT`s after each (the runner sends the block alone, so the `COMMIT` is allowed). Each batch holds row locks on its own rows only; it lifts FORCE row-level security around each batch only when the migrator is RLS-subject (locally — hosted migrators hold BYPASSRLS), so production takes no ACCESS EXCLUSIVE lock. It must be idempotent (fill only rows still unfilled), and readers must fall back while a row is unfilled. Model: [`20270101171741_invoice_items_cost_snapshot_fill.sql`](../../../migrations/20270101171741_invoice_items_cost_snapshot_fill.sql). The lint does not see inside the `DO` body, so the NO FORCE / FORCE bracket there is the author's to keep.
- After a non-transactional migration, the runner **checks for `INVALID` / unready indexes** (the signature of a concurrent build that aborted) and refuses to record the migration as applied. If this fires, drop the broken index (`DROP INDEX CONCURRENTLY IF EXISTS <schema>.<name>`) and re-run `pnpm db:migrate`.

### Append-heavy tables (`audit.logs`, `notify.notifications`)

These tables are **plain (non-partitioned)** tables. Growth is bounded by row-level retention workers (`audit-retention`, `notification-retention`) that batch-`DELETE` rows older than the configured window — there is no partition lifecycle to maintain. New indexes on these tables follow the same rules as any other high-write table: prefer `CREATE INDEX CONCURRENTLY` in a non-transactional migration. The composite keyset indexes added in [`20260520000006_keyset_pagination_indexes.sql`](../../../migrations/20260520000006_keyset_pagination_indexes.sql) were created with a plain `CREATE INDEX` only because the baseline seeds those tables empty (instant build, before any live traffic).

### Since the first release

Production has held data since v9.4.1 (2026-10-25). A migration protects it:

- **Never edit a merged migration** — development applies every merged file, and the runner records each
  applied file by name, so an edit reaches fresh databases only and the environments drift. Fix forward
  with a new file. **An unmerged migration** — added in the same pull request, never on `main`, never
  deployed — may still change in place, with the decision recorded (the iteration's `plans/decisions.md`,
  or the pull request description). This is the one definition; the skills and rules link here.
- **A new column carries its data.** Add it nullable (or with a default), fill the existing rows in the
  same migration, then constrain it (`NOT VALID` + `VALIDATE`, then `SET NOT NULL`). A column that a
  read path depends on is filled before that read ships — `20261101090000_upload_record_binding.sql`
  shipped without its fill and cost every existing attachment its view link until
  `20261104043912_upload_record_binding_backfill.sql`.
- **A fill runs as data, not as the migrator.** The migrator is RLS-subject, so the statement that reads
  or writes a FORCE RLS table sits between `ALTER TABLE … NO FORCE ROW LEVEL SECURITY` and `FORCE ROW
  LEVEL SECURITY` in a transactional file (lint rule `force_rls_data_migration_without_owner_bracket`;
  models: `20261030103639_leads_closed_at.sql`, `20261104043912_upload_record_binding_backfill.sql`).
  `NO FORCE` takes ACCESS EXCLUSIVE until commit, so keep the fill to one statement per table.
- **Every constraint a release adds must still accept what the previous release writes** — see expand /
  contract below.

### Previous-release write compatibility (expand phase of the v9.4.1 → next release)

Four migrations of the release after v9.4.1 refuse writes v9.4.1 still makes, and one leaves the records it
writes without the upload binding the new release reads. v9.4.1 keeps writing while the migrations apply
and the containers swap, and again after a rollback, so
[`20261104043911_previous_release_write_compatibility.sql`](../../../migrations/20261104043911_previous_release_write_compatibility.sql)
completes each such write in the new shape. The data triggers act only on a shape the new release
never writes, so a raw write that breaks a rule on purpose is still refused; the binding triggers fire
on every write that carries keys and repeat what the new release's own bind does next — a no-op for it.

| Trigger (`app.`) | Fills | For the constraint of |
| ---------------- | ----- | --------------------- |
| `trg_<record>_bind_upload_keys_for_previous_release` on `patient_images`, `patient_reports`, `patient_reviews`, `contact_activities`, `payments` | binds the record's confirmed, unbound keys to it | `20261101090000_upload_record_binding` (read links) |
| `trg_leads_closed_at_for_previous_release` | `closed_at` on a status change into / out of a closing status | `chk_leads_closed_at` |
| `trg_medical_purchase_order_items_fill_for_previous_release` | a new line's GST (its medicine's rate, inclusive) and its order's split; received = ordered on a line marked received | `NOT NULL` GST columns, `chk_medical_purchase_order_items_amount`, `chk_medical_purchase_order_items_received` |
| `trg_medical_purchase_orders_split_for_previous_release` | `taxable_total` / `gst_total` when only `total` was written, or a receive kept the total and the split | `chk_medical_purchase_orders_totals` |
| `trg_contacts_date_of_birth_for_previous_release` | `date_of_birth_is_approximate = false` when the date is cleared | `chk_contacts_date_of_birth_approximate` |

Two more protect against **v9.7.2**, the release before fix-medicine-stock-returns (test:
`medical-stock-returns.integration.test.ts`):

| Trigger (`app.`) | Fills | Migration |
| ---------------- | ----- | --------- |
| `trg_supplier_credits_units_for_previous_release` | a new credit's `units_per_pack` from its medicine | `20261229055050_supplier_credits_units_per_pack` |
| `trg_medical_purchase_order_items_costs_for_previous_release` | the GST on the bare batch rate and supplier price written for a "GST on top" line; skipped when the writer sets `app.medicine_costs_with_gst` | `20261229055051_medicine_costs_with_gst` |

One more protects against the release before fix-bill-save-and-contact-form (test:
`patient-packages.integration.test.ts`):

| Trigger (`app.`) | Skips | Migration |
| ---------------- | ----- | --------- |
| `trg_patient_offerings_keep_sold_for_previous_release` | that release's delete of an unused package whose bill line stays with the same item (its bug 12); a cascade, a removed line and a line changed to another item still delete it | `20261229092220_restore_packages_erased_by_a_category_change` |

One more protects against the release before fix-patient-file-edge-cases (test:
`patient-allergies.integration.test.ts`):

| Trigger (`app.`) | Clears | Migration |
| ---------------- | ------ | --------- |
| `trg_patients_no_known_allergies_for_previous_release` | `has_no_known_allergies` when that release, which writes `allergies` alone, puts an allergy on a file marked "no known allergies" (`chk_patients_has_no_known_allergies`) | `20261230045352_patients_has_no_known_allergies` |

Three more complete what the release before fix-day-close-and-bill-form leaves out (tests:
`day-close-figures-and-carry.integration.test.ts`, which keeps the two day-close triggers off to prove
this release's own writes and turns them on where it replays that release, and
`invoice-gst-number.integration.test.ts`):

| Trigger (`app.`) | Fills | Migration |
| ---------------- | ----- | --------- |
| `trg_day_close_events_figures_for_previous_release` | a new `closed` / `auto_closed` event's `counted_cash`, `expected_cash` and `difference_reason` from its day, an `opened` / `recounted` one's `opening_cash` — that release writes the text alone (bug 81) | `20261230075717_day_close_event_figures` |
| `trg_invoices_gst_number_for_previous_release` | a new bill's `gst_number` from its branch — that release writes none (bug 76; `invoice-gst-number.integration.test.ts`). Since `20270101162614` the numbering trigger (`trg_invoices_invoice_number`, which fires after it) sets every new bill's `gst_number` from its locked branch read (VC25), so this one matters only for a bill that arrives with a series; it goes with the other previous-release triggers | `20261230081818_invoices_gst_number` |
| `trg_day_closes_carry_for_previous_release` | carries a close's count to the later open days whose opening was carried, and re-carries a carried day that reopens — that release does neither (bug 77, DC20, DC23). It runs with the update, so that release's auto-close reads the next day already carried when it closes a branch's days in one run; its text function is granted to the app and maintenance roles, which fire it. For this release it finds nothing to do: this release carries a close before the status changes (DC24), so the trigger takes the later days at once — they are the close's own — and finds each at the count. The day-close suite keeps it off to prove this release's carry and replays the previous release as `clinozy_be_app` | `20261230110429_day_closes_carry_for_previous_release` |

One more completes what the release before fix-refunds-credits-and-package-changes leaves out (test:
`medical-sale-cost-bill.integration.test.ts`, which keeps it off to prove this release's own freeze):

| Trigger (`app.`) | Fills | Migration |
| ---------------- | ----- | --------- |
| `trg_invoice_items_cost_for_previous_release` | a new medicine line's `purchase_rate` (its batch's) and `units_per_pack` (its medicine's) — that release writes neither, so its line would read today's values for good (bug 207, RC16). It fires only on an insert with `units_per_pack` null, never on a line written with its cost; this release's sale inserts its lines and freezes them in the same transaction, so the trigger fills the same values first | `20270101171740_invoice_items_cost_for_previous_release` |

Tests: `src/domains/app/__tests__/integration/app-previous-release-writes.integration.test.ts` (each
v9.4.1 write, replayed) and `app-upload-binding.integration.test.ts` (binding on the old write, and the
backfill). **Contract (follow-up):** once the new release is live and a rollback to v9.4.1 is ruled out,
one migration drops the nine triggers and the five `app.fn_*_for_previous_release()` functions above, and the
previous-release suite goes with it. The two v9.7.2 triggers go, with
`MedicinesRepository.markCostsWithGst`, only once a rollback to v9.7.2 is ruled out; the package
guard, the allergy trigger, the day-close event trigger, the invoice GSTIN trigger, the day-close carry trigger and the invoice-line cost trigger go, each with its
function (the carry trigger with `fn_day_close_carried_text_for_previous_release` too), once a rollback
to the release before it is.

While the release before fix-day-close-and-bill-form still runs — the rollout, and after a rollback —
its payment move locks the payment's own day and then its new day, not in date order. A close of the
new day that carries to the later days (this release's carry, or the carry trigger for that release's
close) can then meet it in a deadlock: Postgres ends one after about a second, and its request is a
retryable 409 (DC23). Within this release every day lock a carry can wait on is in date order (DC13).

### Long-held locks in the release after v9.4.1

`20261101100000_user_erasure_attribution_set_null.sql` (109 foreign keys re-added) and
`20261101101100_tenant_composite_foreign_keys.sql` (33) each drop and re-add their foreign keys and
`VALIDATE` them in one transaction. `DROP CONSTRAINT` on a foreign key takes ACCESS EXCLUSIVE on the child
and on the referenced table — `auth.users` among them, from the first statement — and holds it until
commit, so sign-in and every query on those tables wait for the whole file (the "no long lock" in the
first file's header is wrong; the file is applied, so it stays as written).

Measured locally (Postgres 17, warm cache), re-running each file's work in one transaction: 0.80 s and
0.27 s on the `seed:full` data set, 0.84 s and 0.30 s after `BULK_PROFILE=load pnpm db:seed:bulk` (709 k
rows; the tables these files validate stay small there), and one foreign-key `VALIDATE` over 395 k rows
took 45 ms. At production's size the hold is about a second; the larger risk is the wait for each lock:
a long-running transaction on any of the 64 tables they validate, or a table they reference, makes the file wait up to the 5 s `lock_timeout`
while it already holds `auth.users`, up to three attempts. Deploy these two files off-peak, with no long
transaction open (`SELECT pid, now() - xact_start, state, query FROM pg_stat_activity WHERE xact_start <
now() - interval '5 seconds'`), and expect sign-in to pause for a few seconds at worst.

### Long-held locks in the day-close and bill-form release

`20261230081818_invoices_gst_number.sql` (bug 76) fills every bill's `gst_number` from its branch in
one `UPDATE`, between `NO FORCE` and `FORCE` row-level security on `app.branches` and `app.invoices`:
ACCESS EXCLUSIVE on both from the first statement until commit, so every read of a branch or a bill
(scope checks, `/app/branches/my`, every invoice read) waits for the whole file — and so does every
insert, or `branch_id` change, on the 15 tables that point at a branch (patients, appointments,
payments, leads, tasks, medical sales, day closes, bills …): their foreign-key check needs a lock on
`app.branches`. An app connection gives up after a 3 s lock wait (`DATABASE_LOCK_TIMEOUT_MS`) and answers
409. Measured locally
(Postgres 17.10), on a synthetic copy of `app.invoices` with its 12 indexes (partial ones as full) and
300,000 bills whose branch has a GSTIN: 7.5 s — about 2.5 s per 100,000 bills (not measured on
production data) — past about 120,000 such bills those writes give up for the rest of the file.
**Before the deploy**, count them on a copy of production (`SELECT count(*) FROM app.invoices AS invoice
JOIN app.branches AS branch ON branch.id = invoice.branch_id WHERE branch.gst_number IS NOT NULL`); above
120,000, split the fill into batches first (DC21). `20261230075717_day_close_event_figures.sql` holds
ACCESS EXCLUSIVE on `app.day_closes` and `app.day_close_events` while it fills every opening and close
event from its text, so every payment write (it reads its day `FOR SHARE`) waits for the file;
`20261230092209_repair_stale_carried_openings.sql` and `20261230110429_day_closes_carry_for_previous_release.sql` take the same
locks but read only the open days (the second also validates three checks on the events table). Deploy off-peak, with no
long transaction open (the query above): each file waits up to the 5 s `lock_timeout` for its locks,
up to three attempts.

### Expand / contract (keep deploys backward-compatible)

Production runs `pnpm db:migrate` **before** the new application version is rolled out, while the old version still serves traffic. Schema changes must therefore stay compatible with the **currently running** code:

1. **Expand** — add the new index/column/table (additive, backward-compatible). Index additions go in a `migration-transaction: none` migration so writes are never blocked.
2. **Migrate code** — deploy the version that reads/writes the new shape.
3. **Contract** — in a *later* migration (after the old version is fully gone), drop the now-unused column/constraint.

---

## Rollback testing approach

Production deploys are **forward-only**: we do not run automatic down migrations on Railway. Rollback validation is done **before merge** using one of these patterns:

### 1. Neon branch rehearsal (recommended)

1. Create a disposable Neon branch from `production` in project `clinozy-be-production` — prefer `--schema-only` so no patient rows are copied (use a full branch only when the migration backfills data). A branch of the protected `production` branch gets **new role passwords**, so take its URL from `neonctl connection-string <branch> --project-id <id>`, never from `.env.production`.
2. Apply the PR migration: `DATABASE_URL=<branch> pnpm db:migrate`.
3. Run targeted Vitest integration tests and `pnpm test:api-smoke` against the branch.
4. **Simulate rollback** by restoring the branch to a PITR timestamp **before** the migration (Neon console) or by creating a fresh branch from the old snapshot.
5. Redeploy application code at the **previous git tag** against the restored branch and re-run smoke tests.

This validates **RPO/RTO** assumptions in [dr-runbook.md](../../process/dr-runbook.md) without mutating production.

### 2. Local two-step apply

1. `pnpm compose:up && pnpm compose:wait`
2. Migrate to revision *N*: `pnpm db:migrate`
3. Capture schema dump: `pg_dump --schema-only … > /tmp/before.sql`
4. Apply revision *N+1* (the PR migration).
5. Confirm app tests pass at *N+1*.
6. **Logical rollback**: reset DB (`docker compose down -v`, up, migrate only through *N*) and confirm the previous app commit still works — proves the old code path does not require new columns.

### 3. Compensating migration (production rollback)

When a migration already reached production and must be reversed:

1. Ship a **new** forward migration that undoes the effect (drop column added in error, restore constraint, etc.).
2. Never edit merged `migrations/*.sql` files.
3. Run `pnpm db:migrate:lint` with explicit `--allow-destructive` only when architect-approved.

---

## Transaction rollback (CI)

Postgres transaction rollback for multi-write helpers is covered in CI by the integration suite:

```bash
pnpm test:integration
```

(`src/tests/integration/database/transaction-rollback.integration.test.ts` — asserts `withTransaction` rolls back on error and commits on success.) This is **not** SQL migration rollback.

---

## Automated migration rollback test stub (future)

A dedicated Vitest project (`migrations-rollback`) is **not** wired in CI today — Neon branch rehearsal is the supported path. If we add automation later, it should:

- Spin up Testcontainers Postgres
- Apply `migrations/` through file *N*, run a minimal schema assertion
- Apply *N+1*, assert new invariant
- Reset volume and re-apply through *N* only, assert old invariant

Until then, document rollback evidence in the PR (Neon branch name + smoke command output).

---

## ER diagram (dbdiagram.io)

Regenerate [DBML](https://dbml.dbdiagram.io/docs) from **all** `migrations/*.sql` (replay in filename order):

```bash
pnpm tool:generate-dbdiagram
```

Output: [`docs/database/clinozy-be.dbml`](../../database/clinozy-be.dbml) — import at [dbdiagram.io](https://dbdiagram.io/) (File → Import).

The file includes:

- **Primary keys** (`pk`, `increment`, and composite `indexes { ... [pk] }` where defined)
- **Foreign keys** as `Ref:` lines with `delete: cascade | restrict | set null` where defined in SQL
- **RLS** as per-table `Note` blocks (policies from `CREATE POLICY` migrations)
- **TableGroup** per Postgres schema (`auth`, `tenancy`, `billing`, …)

Dropped tables from earlier schema consolidations are omitted from the cumulative model — Stripe is the source of truth for billing documents and payment instruments.

---

## Related commands

| Command | Purpose |
| ------- | ------- |
| `pnpm db:migrate:lint` | Block unsafe DDL in CI |
| `pnpm db:migrate:new <slug>` | Create new migration file with real-time `YYYYMMDDHHMMSS` prefix |
| `pnpm db:migrate:next-prefix` | Print next filename prefix after current max |
| `pnpm db:migrate:dry-run` | Inspect pending SQL |
| `pnpm db:sequences:advance` | After a point-in-time restore, jump every id sequence past the lost window ([dr-runbook.md](../../process/dr-runbook.md#advance-the-id-sequences-after-a-restore)) |
| `pnpm tool:generate-dbdiagram` | Regenerate `docs/database/clinozy-be.dbml` for dbdiagram.io |
| `pnpm verify:base` | migrate → seed → API smoke |
