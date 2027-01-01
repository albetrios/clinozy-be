import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  check,
  date,
  index,
  integer,
  pgPolicy,
  smallint,
  timestamp,
  uniqueIndex,
  varchar,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { appSchema, maintenanceBypassArm } from '@/infrastructure/database/pg-schemas.js';
import { sqlLiteralList } from '@/infrastructure/database/utils/sql-literal.util.js';
import { users } from '@/domains/user/user.schema.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { invoice_items } from '@/domains/app/sub-domains/billing/invoices/invoices.schema.js';
import { offerings } from '@/domains/app/sub-domains/offerings/offerings.schema.js';
import { patients } from '@/domains/app/sub-domains/patients/patients.schema.js';
import { RECORD_DELETE_REASON_VALUES } from '@/shared/constants/record-fields.constants.js';
import { PATIENT_OFFERING_SESSIONS_MAX } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.constants.js';

/**
 * Drizzle table for `app.patient_offerings` — what a patient bought: an offering's sessions and
 * how long they last (launch ROUTE #135, routes-final 7.L).
 *
 * @remarks
 * - **Notes:** bought only by invoicing it (PK4) — written by the invoice service, its soft-delete
 *   columns only with its invoice; sessions move only with treatments (PK5) through one guarded
 *   update, `0 ≤ sessions_used ≤ sessions_total ≤ 999`; a refund that cancels sessions lowers
 *   `sessions_total` and counts them in `sessions_cancelled` (bug 145, RC6); `sessions_per_unit` is what one unit of
 *   its line was sold with — a trigger writes it on an insert and when the row takes another
 *   offering, never when staff change the sessions — null when a sale before the column does not
 *   prove it; `valid_until` none = no expiry; one per
 *   invoice line (`invoice_item_id`, unique, `CASCADE` — held by its treatments' `RESTRICT`). The
 *   patient and the offering `ON DELETE RESTRICT`; the sessions-left index serves what a treatment
 *   can spend. RLS on the organization GUC with the retention-cleanup arm for the purge; not
 *   branch-scoped.
 */
export const patient_offerings = appSchema
  .table(
    'patient_offerings',
    {
      id: bigserial('id', { mode: 'number' }).primaryKey(),
      public_id: varchar('public_id', { length: 28 }).notNull(),
      organization_id: bigint('organization_id', { mode: 'number' })
        .notNull()
        .references(() => organizations.id, { onDelete: 'cascade' }),
      patient_id: bigint('patient_id', { mode: 'number' }).notNull(),
      offering_id: bigint('offering_id', { mode: 'number' }).notNull(),
      // The invoice line that sold it — one per line; it goes with its line (PK4)
      invoice_item_id: bigint('invoice_item_id', { mode: 'number' }).notNull(),
      sessions_total: smallint('sessions_total').notNull(),
      sessions_used: smallint('sessions_used').notNull().default(0),
      // Bug 145 (RC6): sessions given back with a refund — already taken off sessions_total; the
      // credit note that cancelled them gives them back when its money is taken back
      sessions_cancelled: smallint('sessions_cancelled').notNull().default(0),
      // What one unit of its line was sold with — written by trg_patient_offerings_sessions_per_unit;
      // null = not known (sold before the column, its records do not prove it)
      sessions_per_unit: smallint('sessions_per_unit'),
      // The days it was sold with, so its end date follows the bill's date (none = no expiry, or unknown)
      validity_days: integer('validity_days'),
      // None = no expiry
      valid_until: date('valid_until', { mode: 'string' }),
      created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
      updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
      created_by_user_id: bigint('created_by_user_id', { mode: 'number' }).references(
        () => users.id,
        { onDelete: 'set null' },
      ),
      updated_by_user_id: bigint('updated_by_user_id', { mode: 'number' }).references(
        () => users.id,
        { onDelete: 'set null' },
      ),
      deleted_at: timestamp('deleted_at', { withTimezone: true }),
      delete_reason: varchar('delete_reason', { length: 20 }),
      delete_note: varchar('delete_note', { length: 280 }),
    },
    (table) => [
      uniqueIndex('idx_patient_offerings_organization_id_id').on(table.organization_id, table.id),
      foreignKey({
        name: 'patient_offerings_invoice_item_fk',
        columns: [table.organization_id, table.invoice_item_id],
        foreignColumns: [invoice_items.organization_id, invoice_items.id],
      }).onDelete('cascade'),
      index('idx_patient_offerings_organization_invoice_item')
        .on(table.organization_id, table.invoice_item_id)
        .where(sql`${table.invoice_item_id} IS NOT NULL`),
      foreignKey({
        name: 'patient_offerings_offering_fk',
        columns: [table.organization_id, table.offering_id],
        foreignColumns: [offerings.organization_id, offerings.id],
      }).onDelete('restrict'),
      index('idx_patient_offerings_organization_offering')
        .on(table.organization_id, table.offering_id)
        .where(sql`${table.offering_id} IS NOT NULL`),
      foreignKey({
        name: 'patient_offerings_patient_fk',
        columns: [table.organization_id, table.patient_id],
        foreignColumns: [patients.organization_id, patients.id],
      }).onDelete('restrict'),
      index('idx_patient_offerings_organization_patient')
        .on(table.organization_id, table.patient_id)
        .where(sql`${table.patient_id} IS NOT NULL`),
      uniqueIndex('idx_patient_offerings_public_id').on(table.public_id),
      // The patient's tab, newest first
      index('idx_patient_offerings_patient_created').on(
        table.patient_id,
        table.created_at,
        table.id,
      ),
      // What a treatment can spend (PK11)
      index('idx_patient_offerings_patient_offering_left')
        .on(table.patient_id, table.offering_id)
        .where(
          sql`${table.deleted_at} IS NULL AND ${table.sessions_used} < ${table.sessions_total}`,
        ),
      index('idx_patient_offerings_offering_id').on(table.offering_id),
      uniqueIndex('idx_patient_offerings_invoice_item_id').on(table.invoice_item_id),
      index('idx_patient_offerings_deleted_at')
        .on(table.deleted_at)
        .where(sql`${table.deleted_at} IS NOT NULL`),
      index('idx_patient_offerings_created_by_user_id')
        .on(table.created_by_user_id)
        .where(sql`${table.created_by_user_id} IS NOT NULL`),
      index('idx_patient_offerings_updated_by_user_id')
        .on(table.updated_by_user_id)
        .where(sql`${table.updated_by_user_id} IS NOT NULL`),
      check(
        'chk_patient_offerings_sessions_total',
        sql`${table.sessions_total} BETWEEN 0 AND ${sql.raw(String(PATIENT_OFFERING_SESSIONS_MAX))}`,
      ),
      check(
        'chk_patient_offerings_sessions_cancelled',
        sql`${table.sessions_cancelled} BETWEEN 0 AND ${sql.raw(String(PATIENT_OFFERING_SESSIONS_MAX))}`,
      ),
      check(
        'chk_patient_offerings_sessions_used',
        sql`${table.sessions_used} >= 0 AND ${table.sessions_used} <= ${table.sessions_total}`,
      ),
      check(
        'chk_patient_offerings_sessions_per_unit',
        sql`${table.sessions_per_unit} BETWEEN 1 AND ${sql.raw(String(PATIENT_OFFERING_SESSIONS_MAX))}`,
      ),
      check(
        'chk_patient_offerings_validity_days',
        sql`${table.validity_days} IS NULL OR ${table.validity_days} BETWEEN 1 AND 1095`,
      ),
      check('chk_patient_offerings_updated', sql`${table.updated_at} >= ${table.created_at}`),
      check(
        'chk_patient_offerings_delete_reason',
        sql`${table.delete_reason} IN (${sqlLiteralList(RECORD_DELETE_REASON_VALUES)})`,
      ),
      check(
        'chk_patient_offerings_delete_reason_when_deleted',
        sql`(${table.deleted_at} IS NULL) = (${table.delete_reason} IS NULL)`,
      ),
      check(
        'chk_patient_offerings_delete_note_when_other',
        sql`${table.delete_reason} IS DISTINCT FROM 'other' OR ${table.delete_note} IS NOT NULL`,
      ),
      pgPolicy('patient_offerings_tenant_isolation', {
        as: 'permissive',
        for: 'all',
        to: 'public',
        using: sql`${table.organization_id} = (
            SELECT id FROM tenancy.organizations
            WHERE public_id = current_setting('app.current_organization_public_id', true)
          )
          OR ${maintenanceBypassArm('app.global_retention_cleanup')}`,
        withCheck: sql`${table.organization_id} = (
            SELECT id FROM tenancy.organizations
            WHERE public_id = current_setting('app.current_organization_public_id', true)
          )`,
      }),
    ],
  )
  .enableRLS();
