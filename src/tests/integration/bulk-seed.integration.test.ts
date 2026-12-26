/**
 * Bulk-seed integration — verifies `runBulkSeed` (`pnpm db:seed:bulk`, the data under the nightly
 * k6 run) fills every member's inbox: the k6 notification journey opens one of the user's
 * organizations and needs an unread notification there.
 */
import { and, eq, isNull, like } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import { NotificationRepository } from '@/domains/notify/sub-domains/notification/notification.repository.js';
import { notifications } from '@/domains/notify/sub-domains/notification/notification.schema.js';
import { MEMBERSHIP_STATUS } from '@/domains/tenancy/sub-domains/membership/membership.constants.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { organizations } from '@/domains/tenancy/sub-domains/organization/organization.schema.js';
import { runBulkSeed } from '@/scripts/seed/bulk.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';

/** Every active membership of a bulk organization, with the ids the inbox reads take. */
function bulkMemberships() {
  return getOperatorDatabase()
    .select({
      userId: memberships.user_id,
      organizationId: organizations.id,
      organizationPublicId: organizations.public_id,
    })
    .from(memberships)
    .innerJoin(organizations, eq(organizations.id, memberships.organization_id))
    .where(
      and(
        like(organizations.slug, 'bulk-organization-%'),
        eq(memberships.status, MEMBERSHIP_STATUS.ACTIVE),
        isNull(memberships.deleted_at),
      ),
    );
}

// Skipped under `pnpm test:rls-role`: this suite runs the seeders, which are an operator activity by
// design (`seed-runtime-url.ts` points them at `DATABASE_OPERATOR_URL`), so running it as the
// RLS-subject `clinozy_be_app` would assert nothing about whether the application obeys RLS.
const runAsApplicationBehaviour = !process.env.TEST_DATABASE_ROLE;

describe.runIf(runAsApplicationBehaviour)('Bulk seed — integration', () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  it('gives every member an unread notification in each of their organizations', async () => {
    await runBulkSeed({
      ...process.env,
      BULK_PROFILE: 'demo',
      BULK_ORGS: '3',
      BULK_USERS_PER_ORG: '3',
    });

    const members = await bulkMemberships();
    expect(new Set(members.map((member) => member.organizationId)).size).toBe(3);

    const repository = new NotificationRepository();
    const unreadCounts = await Promise.all(
      members.map((member) =>
        repository.countUnreadForUser(member.userId, member.organizationPublicId),
      ),
    );
    expect(unreadCounts.filter((unread) => unread === 0)).toEqual([]);

    // No row belongs to an organization its user is not a member of.
    const memberKeys = new Set(
      members.map((member) => `${member.userId}:${member.organizationId}`),
    );
    const seeded = await getOperatorDatabase()
      .select({
        userId: notifications.user_id,
        organizationId: notifications.organization_id,
      })
      .from(notifications);
    const outside = seeded.filter(
      (row) =>
        row.organizationId !== null && !memberKeys.has(`${row.userId}:${row.organizationId}`),
    );
    expect(seeded.some((row) => row.organizationId !== null)).toBe(true);
    expect(outside).toEqual([]);
  });
});
