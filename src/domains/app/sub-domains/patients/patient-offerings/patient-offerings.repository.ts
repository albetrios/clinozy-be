import { and, asc, eq, inArray, ne, sql, type SQL } from 'drizzle-orm';
import { getRequestDatabase } from '@/infrastructure/database/contexts/database-context-runtime.js';
import {
  type BaseRecordRow,
  BaseRecordRepository,
  nullsLastSortKeys,
  organizationTodaySql,
} from '@/domains/app/base-record.repository.js';
import { invoice_items } from '@/domains/app/sub-domains/billing/invoices/invoices.schema.js';
import { patients } from '@/domains/app/sub-domains/patients/patients.schema.js';
import { databaseUpdatedAtTimestamp } from '@/shared/utils/infrastructure/database-timestamp.util.js';
import {
  PATIENT_OFFERING_SESSIONS_MAX,
  PATIENT_OFFERING_STATUS,
} from './patient-offerings.constants.js';
import { patient_offerings } from './patient-offerings.schema.js';

/**
 * Whether a bought offering is a package — the one rule every reader shares (the list and its
 * filter, a read, a change's answer, the renewal idea): sold with more than one session
 * (`sessions_per_unit` × its line's quantity), or holding more than one now — counting the ones a
 * refund cancelled (bug 145), so a package given back stays one.
 *
 * @remarks
 * - **Algorithm:** both factors are at least 1, so their product passes 1 when either does — no
 *   arithmetic. Sessions per unit not known (null, a sale before the column) count as one, so what the
 *   row has and its line's units decide; never null: `not (…)` is its exact complement.
 */
export function isPackageCondition(): SQL {
  return sql`(${patient_offerings.sessions_total} + ${patient_offerings.sessions_cancelled} > 1 or coalesce(${patient_offerings.sessions_per_unit}, 1) > 1 or exists (select 1 from ${invoice_items} where ${invoice_items.id} = ${patient_offerings.invoice_item_id} and ${invoice_items.quantity} > 1))`;
}

/** Each derived status as a condition (PK5) — used up first, then expired, else active. */
function statusCondition(status: string, organizationId: number): SQL {
  const usedUp = sql`${patient_offerings.sessions_used} >= ${patient_offerings.sessions_total}`;
  const expired = sql`${patient_offerings.valid_until} < ${organizationTodaySql(organizationId)}`;
  if (status === PATIENT_OFFERING_STATUS.USED_UP) return usedUp;
  if (status === PATIENT_OFFERING_STATUS.EXPIRED) return sql`(not (${usedUp}) and ${expired})`;
  return sql`(not (${usedUp}) and not coalesce(${expired}, false))`;
}

/**
 * Persistence for `app.patient_offerings` (launch ROUTE #135, routes-final 7.L) — the shared app
 * record reads and writes on its table.
 *
 * @remarks
 * - **Algorithm:** sorts `created_at` (newest first) and `valid_until` (no expiry last, either
 *   order); derived filters `status` (several — `active`, `used_up`, `expired`, today in the
 *   organization's time zone) and `is_package` ({@link isPackageCondition}).
 */
export class PatientOfferingsRepository extends BaseRecordRepository {
  constructor() {
    super({
      table: patient_offerings,
      entity: 'patientOffering',
      searchColumns: [],
      sortColumns: { created_at: 'created_at' },
      sortKeys: {
        created_at: { keys: [{ value: 'created_at' }], defaultOrder: 'desc' },
        valid_until: {
          keys: nullsLastSortKeys({
            value: () => sql`${patient_offerings.valid_until}`,
            sqlType: 'date',
            empty: sql`'infinity'::date`,
            defaultOrder: 'asc',
          }),
          defaultOrder: 'asc',
        },
      },
      derivedFilters: {
        status: (value, organizationId) =>
          sql`(${sql.join(
            (value as string[]).map((status) => statusCondition(status, organizationId)),
            sql` or `,
          )})`,
        is_package: (value) =>
          value === true ? isPackageCondition() : sql`not ${isPackageCondition()}`,
      },
      defaultSort: 'created_at',
      defaultOrder: 'desc',
    });
  }

  /** The packages among a page's bought offerings, by public id ({@link isPackageCondition}). */
  async findPackages(publicIds: readonly string[], organizationId: number): Promise<Set<string>> {
    if (publicIds.length === 0) return new Set();
    const rows = await getRequestDatabase()
      .select({ id: patient_offerings.public_id })
      .from(patient_offerings)
      .where(
        and(
          eq(patient_offerings.organization_id, organizationId),
          inArray(patient_offerings.public_id, [...publicIds]),
          isPackageCondition(),
        ),
      );
    return new Set(rows.map((row) => row.id));
  }

  /**
   * What a person bought follows them: their deleted files' offerings — used, unused or deleted with
   * their bill — move to `patientId`, the file just opened or brought back (P1 — the only live one).
   * They are held in id order first, as a change or a delete of a bill holds them, so the two wait for
   * each other and never deadlock.
   */
  async followPerson(options: {
    organizationId: number;
    contactId: number;
    patientId: number;
    userId: number | null;
  }): Promise<void> {
    const database = getRequestDatabase();
    const otherFiles = database
      .select({ id: patients.id })
      .from(patients)
      .where(and(eq(patients.contact_id, options.contactId), ne(patients.id, options.patientId)));
    const theirs = and(
      eq(patient_offerings.organization_id, options.organizationId),
      inArray(patient_offerings.patient_id, otherFiles),
    );
    await database
      .select({ id: patient_offerings.id })
      .from(patient_offerings)
      .where(theirs)
      .orderBy(asc(patient_offerings.id))
      .for('update');
    await database
      .update(patient_offerings)
      .set({
        patient_id: options.patientId,
        updated_at: databaseUpdatedAtTimestamp(patient_offerings.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(theirs);
  }

  /** Whether the person still has sessions to use — on a deleted file too. */
  async hasActiveOf(options: { organizationId: number; contactId: number }): Promise<boolean> {
    const rows = await getRequestDatabase()
      .select({ id: patient_offerings.id })
      .from(patient_offerings)
      .innerJoin(patients, eq(patients.id, patient_offerings.patient_id))
      .where(
        and(
          this.liveInOrganization(options.organizationId),
          eq(patients.contact_id, options.contactId),
          statusCondition(PATIENT_OFFERING_STATUS.ACTIVE, options.organizationId),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  /**
   * Bug 145: the live package `publicId` when an invoice line of `invoiceId` sold it — the only
   * package a refund on that bill may cancel sessions of; null otherwise.
   */
  async findIdOnInvoice(options: {
    publicId: string;
    invoiceId: number;
    organizationId: number;
  }): Promise<number | null> {
    const rows = await getRequestDatabase()
      .select({ id: patient_offerings.id })
      .from(patient_offerings)
      .innerJoin(invoice_items, eq(invoice_items.id, patient_offerings.invoice_item_id))
      .where(
        and(
          this.liveInOrganization(options.organizationId),
          eq(patient_offerings.public_id, options.publicId),
          eq(invoice_items.invoice_id, options.invoiceId),
        ),
      )
      .limit(1);
    return rows[0]?.id ?? null;
  }

  /**
   * Bug 145 (RC6, RC7): cancels `sessions` of a package (a refund written or brought back) — or,
   * negative, gives them back (the refund taken back) — in one guarded update: `sessions_total`
   * down and `sessions_cancelled` up by the same number, never below what was used, never past 999.
   * Null when the guard refuses (the sessions are in use); the update holds the row, so a session
   * spent at the same moment runs before or after it, never in between.
   */
  async moveCancelledSessions(options: {
    id: number;
    sessions: number;
    userId: number | null;
  }): Promise<BaseRecordRow | null> {
    const total = sql`${patient_offerings.sessions_total} - ${options.sessions}`;
    const cancelled = sql`${patient_offerings.sessions_cancelled} + ${options.sessions}`;
    const rows = (await getRequestDatabase()
      .update(patient_offerings)
      .set({
        sessions_total: total,
        sessions_cancelled: cancelled,
        updated_at: databaseUpdatedAtTimestamp(patient_offerings.created_at),
        updated_by_user_id: options.userId,
      } as never)
      .where(
        and(
          eq(patient_offerings.id, options.id),
          sql`${total} >= ${patient_offerings.sessions_used}`,
          sql`${total} <= ${PATIENT_OFFERING_SESSIONS_MAX}`,
          sql`${cancelled} between 0 and ${PATIENT_OFFERING_SESSIONS_MAX}`,
        ),
      )
      .returning()) as BaseRecordRow[];
    return rows[0] ?? null;
  }

  /** Removes a patient offering whose line no longer sells sessions (nothing spent — PK4, B12). */
  async deleteById(id: number): Promise<void> {
    await getRequestDatabase().delete(patient_offerings).where(eq(patient_offerings.id, id));
  }
}
