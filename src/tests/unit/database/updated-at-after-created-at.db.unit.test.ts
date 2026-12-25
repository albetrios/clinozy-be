import { eq, sql } from 'drizzle-orm';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createMembership,
  createRoleWithPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { MembershipRepository } from '@/domains/tenancy/sub-domains/membership/membership.repository.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { OrganizationSettingsRepository } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.repository.js';
import { organization_settings } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.schema.js';
import { UserSettingsRepository } from '@/domains/user/sub-domains/user-settings/user-settings.repository.js';
import { user_settings } from '@/domains/user/sub-domains/user-settings/user-settings.schema.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/** A time after the writing transaction's own `now()`, as a row another transaction just inserted. */
const A_MINUTE_AHEAD = sql`now() + interval '1 minute'`;

/**
 * A transaction that began before another one's insert committed changes that new row with an older
 * `now()`; `chk_<table>_updated` (`updated_at >= created_at`) refused it (23514) and the save was
 * lost. Each row here is stamped a minute ahead to stand for it.
 */
describe('updated_at never before created_at', () => {
  beforeEach(async () => {
    await cleanupDatabase();
  });

  it('saves user settings over a row created after this transaction began', async () => {
    const user = await createTestUser();
    await getOperatorDatabase()
      .insert(user_settings)
      .values({ user_id: user.id, created_at: A_MINUTE_AHEAD, updated_at: A_MINUTE_AHEAD });

    const row = await new UserSettingsRepository().upsert(user.id, { language: 'es' });

    expect(row.language).toBe('es');
    expect(row.updated_at.getTime()).toBeGreaterThanOrEqual(row.created_at.getTime());
  });

  it('saves organization settings over a row created after this transaction began', async () => {
    const user = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: user.id });
    const stamps = { created_at: A_MINUTE_AHEAD, updated_at: A_MINUTE_AHEAD };
    await getOperatorDatabase()
      .insert(organization_settings)
      .values({ organization_id: organization.id, ...stamps })
      .onConflictDoUpdate({ target: organization_settings.organization_id, set: stamps });

    const row = await new OrganizationSettingsRepository().upsert(organization.id, {
      default_locale: 'es',
    });

    expect(row.default_locale).toBe('es');
    expect(row.updated_at.getTime()).toBeGreaterThanOrEqual(row.created_at.getTime());
  });

  it('suspends a member whose row was created after this transaction began', async () => {
    const owner = await createTestUser();
    const member = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: owner.id });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: [],
    });
    await createMembership({
      userId: member.id,
      organizationId: organization.id,
      roleId: role.id,
    });
    await getOperatorDatabase()
      .update(memberships)
      .set({ created_at: A_MINUTE_AHEAD, updated_at: A_MINUTE_AHEAD })
      .where(eq(memberships.user_id, member.id));

    const [row] = await new MembershipRepository().suspendExcessActiveMembers({
      organization_id: organization.id,
      owner_user_id: owner.id,
      suspend_count: 1,
    });

    expect(row?.status).toBe('suspended');
    expect(row!.updated_at.getTime()).toBeGreaterThanOrEqual(row!.created_at.getTime());
  });
});
