import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  getOperatorPool,
  operatorQuery,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';

/**
 * Runs data-repair migrations again, each in its own transaction as the runner does — after
 * `rewind`, the statements that put the schema back to where the first file found it, in its
 * transaction. Answers what they raised, each as `<severity> <message>`: a NOTICE is what the public
 * deploy log prints, a LOG what only the database server's own log keeps.
 */
export async function runRepairMigrations(options: {
  files: readonly string[];
  rewind?: readonly string[];
}): Promise<string[]> {
  const notices: string[] = [];
  const client = await getOperatorPool().connect();
  const keepNotice = (notice: { severity?: string | undefined; message?: string | undefined }) => {
    notices.push(`${notice.severity ?? ''} ${notice.message ?? ''}`);
  };
  client.on('notice', keepNotice);
  try {
    for (const [index, file] of options.files.entries()) {
      const contents = await readFile(resolve(process.cwd(), 'migrations', file), 'utf8');
      const statements = contents
        .split(/\n--> statement-breakpoint\s*\n?/g)
        .map((statement) => statement.trim())
        .filter((statement) => statement.length > 0);
      await client.query('BEGIN');
      // As a deploy runs them: a role row-level security applies to
      await client.query('SET LOCAL ROLE clinozy_be_owner');
      await client.query("SET LOCAL client_min_messages = 'log'");
      for (const statement of index === 0 ? (options.rewind ?? []) : []) {
        await client.query(statement);
      }
      for (const statement of statements) await client.query(statement);
      await client.query('COMMIT');
    }
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.off('notice', keepNotice);
    client.release();
  }
  return notices;
}

/**
 * Files what the API staged in `audit.outbox` into `audit.logs`, as the drain worker does — a suite
 * runs no worker, so without it every change is still waiting.
 */
export async function drainAuditOutbox(): Promise<void> {
  await withOperatorTransaction(async (transaction) => {
    await transaction`
      INSERT INTO audit.logs
        (public_id, organization_id, actor_user_id, action, resource_type, metadata, created_at)
      SELECT 'alog_' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 21), organization.id,
        member.id, staged.action, staged.resource_type, staged.metadata, staged.created_at
      FROM audit.outbox AS staged
      LEFT JOIN tenancy.organizations AS organization
        ON organization.public_id = staged.organization_public_id
      LEFT JOIN auth.users AS member ON member.public_id = staged.actor_user_public_id
      WHERE staged.status = 'PENDING'
      ORDER BY staged.created_at, staged.id`;
    await transaction`
      UPDATE audit.outbox SET status = 'PROCESSED', processed_at = now() WHERE status = 'PENDING'`;
  });
}

/** An audit row of a change made through the API, as the drain worker files it. */
export async function insertAuditRow(options: {
  organizationPublicId: string;
  action: string;
  metadata: Record<string, unknown>;
}): Promise<void> {
  await operatorQuery`
    INSERT INTO audit.logs (public_id, organization_id, action, resource_type, metadata, created_at)
    SELECT ${generatePublicId('auditLog')}, id, ${options.action}, 'test',
      ${JSON.stringify(options.metadata)}::text::jsonb, clock_timestamp()
    FROM tenancy.organizations WHERE public_id = ${options.organizationPublicId}`;
}

/**
 * Erases a bill line's package as the release before fix-bill-save-and-contact-form did (its bug 12)
 * — with the guard that now skips that delete off for the moment.
 */
export async function erasePackageOfLine(linePublicId: string): Promise<void> {
  const guard = 'trg_patient_offerings_keep_sold_for_previous_release';
  await withOperatorTransaction(async (transaction) => {
    await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
    await transaction.unsafe(`ALTER TABLE app.patient_offerings DISABLE TRIGGER ${guard}`);
    await transaction.unsafe('RESET ROLE');
    await transaction`
      DELETE FROM app.patient_offerings
      WHERE invoice_item_id = (SELECT id FROM app.invoice_items WHERE public_id = ${linePublicId})`;
    await transaction.unsafe('SET LOCAL ROLE clinozy_be_owner');
    await transaction.unsafe(`ALTER TABLE app.patient_offerings ENABLE TRIGGER ${guard}`);
  });
}
