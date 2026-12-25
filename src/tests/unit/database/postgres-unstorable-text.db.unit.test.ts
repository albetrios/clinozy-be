import { type SQL, sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { getPostgresErrorCode } from '@/shared/utils/infrastructure/postgres-error.util.js';
import { hasNulCharacter } from '@/shared/utils/text/storable-text.util.js';

const NUL = '\u0000';

/** The SQLSTATE the statement failed with, read the way the error handler reads it. */
async function failureCodeOf(statement: SQL): Promise<string | undefined> {
  try {
    await getOperatorDatabase().execute(statement);
  } catch (error) {
    return getPostgresErrorCode(error);
  }
  throw new Error('expected Postgres to refuse the statement');
}

/**
 * The two SQLSTATEs the error handler answers with a 400 (`errors:databaseUnstorableCharacter`)
 * are the ones Postgres really gives a NUL (U+0000) through node-postgres and Drizzle: `22021`
 * (character_not_in_repertoire) for a `text` value, `22P05` (untranslatable_character) for one in
 * `jsonb`.
 */
describe('Postgres refusing a NUL', () => {
  it('answers a NUL in a text value with 22021', async () => {
    expect(await failureCodeOf(sql`SELECT ${`Acme${NUL}`}::text AS name`)).toBe('22021');
  });

  it('answers a NUL in a jsonb value with 22P05', async () => {
    const filters = JSON.stringify({ q: [`Hi${NUL}`] });
    expect(await failureCodeOf(sql`SELECT ${filters}::jsonb AS filters`)).toBe('22P05');
  });

  it('is what hasNulCharacter finds before the statement is ever sent', () => {
    expect(hasNulCharacter(`Acme${NUL}`)).toBe(true);
    expect(hasNulCharacter({ q: [`Hi${NUL}`] })).toBe(true);
  });
});
