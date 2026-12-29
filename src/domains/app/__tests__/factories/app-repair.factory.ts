import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import { getOperatorPool, operatorQuery } from '@/tests/helpers/operator-database.js';

/**
 * Runs data-repair migrations again, each in its own transaction as the runner does — after
 * `rewind`, the statements that put the schema back to where the first file found it, in its
 * transaction. Answers the notices they raised (what a repair leaves for a person).
 */
export async function runRepairMigrations(options: {
  files: readonly string[];
  rewind?: readonly string[];
}): Promise<string[]> {
  const notices: string[] = [];
  const client = await getOperatorPool().connect();
  const keepNotice = (notice: { message?: string | undefined }) => {
    notices.push(notice.message ?? '');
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
