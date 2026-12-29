import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgPolicy,
  smallint,
  timestamp,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/pg-core';
import { appSchema } from '@/infrastructure/database/pg-schemas.js';
import { sqlLiteral, sqlLiteralList } from '@/infrastructure/database/utils/sql-literal.util.js';
import { users } from '@/domains/user/user.schema.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import {
  medicine_batches,
  medicines,
} from '@/domains/app/sub-domains/medical/medicines/medicines.schema.js';
import { suppliers } from '@/domains/app/sub-domains/medical/suppliers/suppliers.schema.js';
import { MEDICINE_UNITS_PER_PACK_MAX } from '@/domains/app/sub-domains/medical/medicines/medicines.constants.js';
import { SUPPLIER_CREDIT_VOID_REASON_VALUES } from './supplier-credits.constants.js';

/**
 * Drizzle table for `app.supplier_credits` — stock returned to a supplier, owed back (launch
 * ROUTE #153, routes-final 11.C, MD11).
 *
 * @remarks
 * - **Notes:** `quantity` counts units, `units_per_pack` of them to a pack when the stock went back
 *   (MS12); `pack_rate` is what a pack cost, and `amount` the quantity's share of it, rounded once
 *   (MS18) — on an older credit, without it, quantity × `rate`, one unit's rate; `applied_amount` is what has been
 *   set against the supplier's received orders (their `credited_amount`) — open until it reaches
 *   the amount. Never changed but for the applied amount; voided and undone (MD32 — `deleted_at`,
 *   `delete_reason`, `delete_note`), a voided credit kept, never purged; the supplier, medicine and
 *   batch stay (`RESTRICT`); the member who returned it is K8's composite key (`RESTRICT`, K2). RLS
 *   on the organization GUC.
 */
export const supplier_credits = appSchema
  .table(
    'supplier_credits',
    {
      id: bigserial('id', { mode: 'number' }).primaryKey(),
      public_id: varchar('public_id', { length: 28 }).notNull(),
      organization_id: bigint('organization_id', { mode: 'number' })
        .notNull()
        .references(() => organizations.id, { onDelete: 'cascade' }),
      supplier_id: bigint('supplier_id', { mode: 'number' })
        .notNull()
        .references(() => suppliers.id, { onDelete: 'restrict' }),
      medicine_id: bigint('medicine_id', { mode: 'number' })
        .notNull()
        .references((): AnyPgColumn => medicines.id, { onDelete: 'restrict' }),
      medicine_batch_id: bigint('medicine_batch_id', { mode: 'number' })
        .notNull()
        .references((): AnyPgColumn => medicine_batches.id, { onDelete: 'restrict' }),
      quantity: integer('quantity').notNull(),
      units_per_pack: smallint('units_per_pack'),
      rate: numeric('rate', { precision: 12, scale: 2 }).notNull(),
      pack_rate: numeric('pack_rate', { precision: 12, scale: 2 }),
      amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
      applied_amount: numeric('applied_amount', { precision: 12, scale: 2 })
        .notNull()
        .default('0.00'),
      created_by_membership_id: bigint('created_by_membership_id', { mode: 'number' }),
      created_at: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
      updated_at: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
      deleted_at: timestamp('deleted_at', { withTimezone: true }),
      delete_reason: varchar('delete_reason', { length: 16 }),
      delete_note: varchar('delete_note', { length: 280 }),
      created_by_user_id: bigint('created_by_user_id', { mode: 'number' }).references(
        () => users.id,
        { onDelete: 'set null' },
      ),
      updated_by_user_id: bigint('updated_by_user_id', { mode: 'number' }).references(
        () => users.id,
        { onDelete: 'set null' },
      ),
    },
    (table) => [
      index('idx_supplier_credits_supplier_id').on(table.supplier_id),
      index('idx_supplier_credits_organization_created_by').on(
        table.organization_id,
        table.created_by_membership_id,
      ),
      uniqueIndex('idx_supplier_credits_public_id').on(table.public_id),
      index('idx_supplier_credits_organization_created').on(
        table.organization_id,
        table.created_at,
        table.id,
      ),
      // A supplier's live open credits, oldest first — applied to their dues (MD11, MD32)
      index('idx_supplier_credits_supplier_live_open')
        .on(table.supplier_id, table.created_at, table.id)
        .where(sql`${table.deleted_at} IS NULL AND ${table.applied_amount} < ${table.amount}`),
      index('idx_supplier_credits_medicine_id').on(table.medicine_id),
      index('idx_supplier_credits_medicine_batch_id').on(table.medicine_batch_id),
      index('idx_supplier_credits_created_by_user_id')
        .on(table.created_by_user_id)
        .where(sql`${table.created_by_user_id} IS NOT NULL`),
      index('idx_supplier_credits_updated_by_user_id')
        .on(table.updated_by_user_id)
        .where(sql`${table.updated_by_user_id} IS NOT NULL`),
      check('chk_supplier_credits_quantity', sql`${table.quantity} > 0`),
      check(
        'chk_supplier_credits_units_per_pack',
        sql`${table.units_per_pack} >= 1 AND ${table.units_per_pack} <= ${sqlLiteral(MEDICINE_UNITS_PER_PACK_MAX)}`,
      ),
      check(
        'chk_supplier_credits_pack_rate',
        sql`${table.pack_rate} > 0 AND ${table.units_per_pack} IS NOT NULL OR ${table.pack_rate} IS NULL`,
      ),
      check('chk_supplier_credits_rate', sql`${table.rate} >= 0`),
      check(
        'chk_supplier_credits_amount',
        sql`${table.amount} = CASE WHEN ${table.pack_rate} IS NULL THEN ${table.quantity} * ${table.rate} ELSE round(${table.quantity} * ${table.pack_rate} / ${table.units_per_pack}, 2) END`,
      ),
      check(
        'chk_supplier_credits_applied_amount',
        sql`${table.applied_amount} >= 0 AND ${table.applied_amount} <= ${table.amount}`,
      ),
      check('chk_supplier_credits_updated', sql`${table.updated_at} >= ${table.created_at}`),
      check(
        'chk_supplier_credits_delete_reason',
        sql`${table.delete_reason} IN (${sqlLiteralList(SUPPLIER_CREDIT_VOID_REASON_VALUES)})`,
      ),
      check(
        'chk_supplier_credits_delete_reason_when_deleted',
        sql`(${table.deleted_at} IS NULL) = (${table.delete_reason} IS NULL)`,
      ),
      check(
        'chk_supplier_credits_delete_note_when_other',
        sql`${table.delete_reason} IS DISTINCT FROM 'other' OR ${table.delete_note} IS NOT NULL`,
      ),
      foreignKey({
        name: 'supplier_credits_created_by_membership_fk',
        columns: [table.organization_id, table.created_by_membership_id],
        foreignColumns: [memberships.organization_id, memberships.id],
      }).onDelete('restrict'),
      pgPolicy('supplier_credits_tenant_isolation', {
        as: 'permissive',
        for: 'all',
        to: 'public',
        using: sql`${table.organization_id} = (
            SELECT id FROM tenancy.organizations
            WHERE public_id = current_setting('app.current_organization_public_id', true)
          )`,
        withCheck: sql`${table.organization_id} = (
            SELECT id FROM tenancy.organizations
            WHERE public_id = current_setting('app.current_organization_public_id', true)
          )`,
      }),
    ],
  )
  .enableRLS();
