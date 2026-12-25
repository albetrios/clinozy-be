import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { sql as drizzleSql } from 'drizzle-orm';
import { user_notification_preferences } from '@/domains/user/sub-domains/user-notification-preferences/user-notification-preferences.schema.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import {
  grantClinozyBeAppRoleForTests,
  executeAsClinozyBeAppUser,
} from '@/tests/helpers/rls-matrix.helper.js';

/**
 * Regression guard for the notification-choices reader the dispatch uses before each send.
 *
 * The dispatch runs under the organization's context, while `auth.user_notification_preferences` is
 * FORCE RLS and owner-only: a plain read matches ZERO rows as `clinozy_be_app`, so a person's "off"
 * would silently be ignored. `auth.resolve_notification_choices_by_user_ids` is the SECURITY DEFINER
 * reader. This runs as `clinozy_be_app` because the harness's own role would hide the difference.
 */
type ChoiceRow = {
  user_id: number | string;
  notification_type: string;
  channel: string;
  is_enabled: boolean;
};

function rowsFromResult(result: unknown): ChoiceRow[] {
  return (
    Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? [])
  ) as ChoiceRow[];
}

describe('Security: notification choices reader under FORCE RLS', () => {
  beforeAll(async () => {
    await grantClinozyBeAppRoleForTests();
  });

  beforeEach(async () => {
    await cleanupDatabase();
  });

  async function storeChoices(userId: number) {
    await getOperatorDatabase()
      .insert(user_notification_preferences)
      .values([
        {
          user_id: userId,
          notification_type: 'membership.invite_accepted',
          channel: 'EMAIL',
          is_enabled: false,
        },
        {
          user_id: userId,
          notification_type: 'billing.payment_failed',
          channel: 'EMAIL',
          is_enabled: true,
        },
      ]);
  }

  it('answers only the asked people and types, with no user context', async () => {
    const asked = await createTestUser();
    const other = await createTestUser();
    await storeChoices(asked.id);
    await storeChoices(other.id);

    const rows = await executeAsClinozyBeAppUser(null, async (transaction) =>
      rowsFromResult(
        await transaction.execute(
          drizzleSql`SELECT * FROM auth.resolve_notification_choices_by_user_ids(ARRAY[${asked.id}]::bigint[], ARRAY['membership.invite_accepted']::text[])`,
        ),
      ),
    );

    expect(rows.map((row) => ({ ...row, user_id: Number(row.user_id) }))).toEqual([
      {
        user_id: asked.id,
        notification_type: 'membership.invite_accepted',
        channel: 'EMAIL',
        is_enabled: false,
      },
    ]);
  });

  it('a plain read of the table under the same context sees nothing (documents the trap)', async () => {
    const user = await createTestUser();
    await storeChoices(user.id);

    const rows = await executeAsClinozyBeAppUser(null, async (transaction) =>
      rowsFromResult(
        await transaction.execute(
          drizzleSql`SELECT user_id, notification_type, channel, is_enabled FROM auth.user_notification_preferences WHERE user_id = ${user.id}`,
        ),
      ),
    );

    expect(rows).toHaveLength(0);
  });

  it('is not executable by PUBLIC', async () => {
    const [row] = rowsFromResult(
      await getOperatorDatabase().execute(
        drizzleSql`SELECT EXISTS (
          SELECT 1 FROM information_schema.routine_privileges
          WHERE routine_schema = 'auth'
            AND routine_name = 'resolve_notification_choices_by_user_ids'
            AND grantee = 'PUBLIC'
        ) AS is_enabled`,
      ),
    );
    expect(row?.is_enabled).toBe(false);
  });
});
