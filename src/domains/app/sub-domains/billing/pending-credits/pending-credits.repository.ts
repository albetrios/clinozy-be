import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  BaseRecordRepository,
  type BaseRecordRow,
  nullsLastSortKeys,
} from '@/domains/app/base-record.repository.js';
import { contactSearchSql } from '@/domains/app/sub-domains/billing/payments/payments.repository.js';
import { INVOICE_TYPE } from '@/domains/app/sub-domains/billing/invoices/invoices.constants.js';
import { invoices } from '@/domains/app/sub-domains/billing/invoices/invoices.schema.js';
import { medical_sale_returns } from '@/domains/app/sub-domains/medical/medical-sales/medical-sales.schema.js';
import { ConflictError } from '@/shared/errors/index.js';
import { databaseUpdatedAtTimestamp } from '@/shared/utils/infrastructure/database-timestamp.util.js';
import { PENDING_CREDIT_STATUS } from './pending-credits.constants.js';
import { pending_credits } from './pending-credits.schema.js';

/**
 * Persistence for `app.pending_credits` (launch ROUTE #136, routes-final 8.D) — the shared app
 * record reads and writes, plus the settled amount its settlements keep (B24).
 *
 * @remarks
 * - **Algorithm:** `q` on the typed party name, the contact (their names and numbers, typed any way, D81) or the
 *   number (`CR-2`); sorts `created_at` (newest
 *   first) and `settle_by` (soonest first, none last); the settle-by range is a column range; the
 *   derived filter `is_medical_store` keeps the medical store's credits (D90 — naming a `medical`
 *   invoice, or left by a return kept as store credit, MD33). The settled amount moves in one
 *   guarded statement — never below 0 nor above the amount — and the status follows it: `open`
 *   while some is left, else how the last part was settled.
 */
export class PendingCreditsRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: pending_credits,
      entity: 'pendingCredit',
      searchColumns: ['party_name'],
      searchExpressions: [contactSearchSql(pending_credits.contact_id)],
      searchReadsTypedNumbers: true,
      numberColumn: 'pending_credit_number',
      sortColumns: { created_at: 'created_at' },
      sortKeys: {
        // A credit with no settle-by date comes last in either order
        settle_by: {
          keys: nullsLastSortKeys({
            value: () => sql`${pending_credits.settle_by}`,
            sqlType: 'date',
            empty: sql`'infinity'::date`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
      },
      derivedFilters: {
        is_medical_store: () =>
          sql`(exists (select 1 from ${invoices} where ${invoices.id} = ${pending_credits.invoice_id} and ${invoices.type} = ${INVOICE_TYPE.MEDICAL}) or exists (select 1 from ${medical_sale_returns} where ${medical_sale_returns.pending_credit_id} = ${pending_credits.id}))`,
      },
      defaultSort: 'created_at',
      defaultOrder: 'desc',
    });
  }

  /** MD33: whether a medical sale's return, kept as store credit, left this credit. */
  async isReturnStoreCredit(id: number): Promise<boolean> {
    const rows = await getRequestDatabase()
      .select({ id: medical_sale_returns.id })
      .from(medical_sale_returns)
      .where(eq(medical_sale_returns.pending_credit_id, id))
      .limit(1);
    return rows.length > 0;
  }

  /**
   * RC9 (bug 148): a store credit left by a return that was undone stays deleted — it would give the
   * customer money the return no longer gives; a 409 `return_undone` ("This store credit belongs to a
   * return that was undone" — "Undo return" took it back).
   * Any other credit is restored as any record.
   */
  override async restore(
    id: number,
    updated_by_user_id: number | null,
  ): Promise<BaseRecordRow | null> {
    const undone = await getRequestDatabase()
      .select({ id: medical_sale_returns.id })
      .from(medical_sale_returns)
      .where(
        and(
          eq(medical_sale_returns.pending_credit_id, id),
          isNotNull(medical_sale_returns.deleted_at),
        ),
      )
      .limit(1);
    if (undone.length > 0) {
      throw new ConflictError('errors:pendingCreditOfUndoneReturn').withReason('return_undone');
    }
    return super.restore(id, updated_by_user_id);
  }

  /**
   * B23: the credits that name an invoice stop naming it — it moved to another contact, whose money
   * their settlement must never touch (a typed party's credit has no contact to compare).
   */
  async leaveInvoice(options: { invoiceId: number; userId: number | null }): Promise<void> {
    await getRequestDatabase()
      .update(pending_credits)
      .set({
        invoice_id: null,
        updated_at: databaseUpdatedAtTimestamp(pending_credits.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(eq(pending_credits.invoice_id, options.invoiceId));
  }

  /**
   * B24: moves a live credit's settled amount by `delta` — `open` while some is left, else
   * `settledStatus`; null when the credit is gone or the move would leave 0–amount.
   */
  async adjustSettled(options: {
    id: number;
    delta: number;
    settledStatus: string;
    userId: number | null;
  }): Promise<BaseRecordRow | null> {
    const moved = sql`${pending_credits.settled_amount} + ${options.delta}`;
    const rows = (await getRequestDatabase()
      .update(pending_credits)
      .set({
        settled_amount: moved,
        status: sql`case when ${moved} < ${pending_credits.amount} then ${PENDING_CREDIT_STATUS.OPEN} else ${options.settledStatus} end`,
        updated_at: databaseUpdatedAtTimestamp(pending_credits.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(
        and(
          eq(pending_credits.id, options.id),
          isNull(pending_credits.deleted_at),
          sql`${moved} >= 0`,
          sql`${moved} <= ${pending_credits.amount}`,
        ),
      )
      .returning()) as BaseRecordRow[];
    return rows[0] ?? null;
  }
}
