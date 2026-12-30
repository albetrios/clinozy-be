import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  createMembership,
  createRoleWithPermissions,
  seedAllPermissions,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { role_permissions } from '@/domains/tenancy/sub-domains/member-roles/member-role-permission/member-role-permission.schema.js';
import { roles } from '@/domains/tenancy/sub-domains/member-roles/member-role.schema.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import {
  getOperatorDatabase,
  operatorQuery,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { injectAuthenticated } from '@/tests/helpers/test-http-inject.helper.js';

type HttpResponse = Awaited<ReturnType<typeof injectAuthenticated>>;
type Send = () => Promise<HttpResponse>;

const {
  API_KEY_READ,
  MEMBERSHIP_CREATE,
  MEMBERSHIP_DELETE,
  MEMBERSHIP_READ,
  MEMBERSHIP_UPDATE,
  ORGANIZATION_DELETE,
  ORGANIZATION_READ,
  ORGANIZATION_UPDATE,
  ROLE_CREATE,
  ROLE_DELETE,
  ROLE_READ,
  ROLE_UPDATE,
} = TENANCY_PERMISSIONS;

/** What both managers hold: everything these tests hand out, but not `organization:delete`. */
const MANAGER_CODES = [
  API_KEY_READ,
  MEMBERSHIP_CREATE,
  MEMBERSHIP_DELETE,
  MEMBERSHIP_READ,
  MEMBERSHIP_UPDATE,
  ORGANIZATION_READ,
  ORGANIZATION_UPDATE,
  ROLE_CREATE,
  ROLE_DELETE,
  ROLE_READ,
  ROLE_UPDATE,
];

/**
 * Bug 35 over HTTP on the real database: a save changes only the codes it names, and saves of one
 * role run one after the other, so nobody's change is undone and none fails on another's.
 */
describe('Role permission changes — Integration', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { app: testApplication } = await createTestApp();
    app = testApplication;
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
    await seedAllPermissions();
  });

  /** A clinic with an owner, two role managers and the role they both change. */
  async function createClinic({ codes }: { codes: string[] }) {
    const owner = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: owner.id });
    const ownerRole = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: MANAGER_CODES,
    });
    await createMembership({
      userId: owner.id,
      organizationId: organization.id,
      roleId: ownerRole.id,
    });
    const managerRole = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: MANAGER_CODES,
    });
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: codes,
      createdByUserId: owner.id,
    });
    async function addManager() {
      const user = await createTestUser();
      await createMembership({
        userId: user.id,
        organizationId: organization.id,
        roleId: managerRole.id,
      });
      const token = await generateTestToken({
        userId: user.public_id,
        organizationPublicId: organization.public_id,
      });
      const request =
        (method: 'GET' | 'PUT' | 'PATCH', payload?: object, roleId = role.public_id): Send =>
        () =>
          injectAuthenticated(app, {
            method,
            url: testApiPath(`/tenancy/organization/roles/${roleId}/permissions`),
            token,
            ...(payload === undefined ? {} : { payload }),
          });
      return {
        user,
        token,
        get: request('GET'),
        put: (permission_codes: string[], roleId?: string) =>
          request('PUT', { permission_codes }, roleId),
        change: ({ add, remove }: { add?: string[]; remove?: string[] }, roleId?: string) =>
          request(
            'PATCH',
            {
              ...(add === undefined ? {} : { add_permission_codes: add }),
              ...(remove === undefined ? {} : { remove_permission_codes: remove }),
            },
            roleId,
          ),
      };
    }
    return {
      owner,
      ownerRole,
      role,
      first: await addManager(),
      second: await addManager(),
    };
  }

  function storedRows(roleId: number) {
    return getOperatorDatabase()
      .select()
      .from(role_permissions)
      .where(eq(role_permissions.role_id, roleId));
  }

  async function storedCodes(roleId: number): Promise<string[]> {
    return (await storedRows(roleId)).map((row) => row.permission_code).sort();
  }

  function answeredCodes(response: HttpResponse): string[] {
    const { data } = response.json() as { data: Array<{ permission_code: string }> };
    return data.map((row) => row.permission_code).sort();
  }

  function expectAllOk(responses: HttpResponse[]) {
    for (const response of responses) expect(response.statusCode, response.body).toBe(200);
  }

  async function waitForWaiting(expected: number) {
    await expect
      .poll(
        async () => {
          const [row] = await operatorQuery<Array<{ waiting: number }>>`
            SELECT count(*)::int AS waiting FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event_type = 'Lock'`;
          return row?.waiting;
        },
        { timeout: 2_500, interval: 10 },
      )
      .toBe(expected);
  }

  /**
   * Sends the requests while another unit holds the role's row, each once the one before it waits,
   * then lets them go: all are under way at once, and they reach the row in the order given.
   * `isRoleDeleted` deletes the role in the holding unit.
   */
  async function sendOverlapping({
    roleId,
    isRoleDeleted = false,
    requests,
  }: {
    roleId: number;
    isRoleDeleted?: boolean;
    requests: Send[];
  }): Promise<HttpResponse[]> {
    const sent: Array<Promise<HttpResponse>> = [];
    await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM tenancy.roles WHERE id = ${roleId} FOR UPDATE`;
      if (isRoleDeleted) {
        await transaction`UPDATE tenancy.roles SET deleted_at = now(), delete_reason = 'mistake' WHERE id = ${roleId}`;
      }
      for (const request of requests) {
        sent.push(request());
        await waitForWaiting(sent.length);
      }
    });
    return Promise.all(sent);
  }

  describe('saves at the same time', () => {
    it('two people changing two different boxes both keep their change', async () => {
      const { role, first, second } = await createClinic({
        codes: [ORGANIZATION_READ, MEMBERSHIP_READ],
      });

      expectAllOk(
        await Promise.all([
          first.change({ add: [ROLE_READ] })(),
          second.change({ remove: [MEMBERSHIP_READ] })(),
        ]),
      );
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ, ROLE_READ].sort());

      const overlapping = await sendOverlapping({
        roleId: role.id,
        requests: [first.change({ add: [API_KEY_READ] }), second.change({ remove: [ROLE_READ] })],
      });
      expectAllOk(overlapping);
      expect(await storedCodes(role.id)).toEqual([API_KEY_READ, ORGANIZATION_READ].sort());
      // The second answer already shows the first person's change.
      expect(answeredCodes(overlapping[1]!)).toEqual([API_KEY_READ, ORGANIZATION_READ].sort());
    });

    it('the same box ticked by both is one row and no error', async () => {
      const { role, first, second } = await createClinic({ codes: [] });
      const tick = { add: [ROLE_READ] };

      expectAllOk(
        await sendOverlapping({
          roleId: role.id,
          requests: [first.change(tick), second.change(tick)],
        }),
      );
      const rows = await storedRows(role.id);
      expect(rows.map((row) => row.permission_code)).toEqual([ROLE_READ]);
      expect(rows[0]!.created_by_user_id).toBe(first.user.id);
    });

    it('the same box ticked by one and unticked by the other: the last one wins', async () => {
      const { role, first, second } = await createClinic({ codes: [ORGANIZATION_READ] });
      const tick = first.change({ add: [ROLE_READ] });
      const untick = second.change({ remove: [ROLE_READ] });

      expectAllOk(await sendOverlapping({ roleId: role.id, requests: [tick, untick] }));
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ]);

      expectAllOk(await sendOverlapping({ roleId: role.id, requests: [untick, tick] }));
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ, ROLE_READ].sort());
    });

    it('eight changes of eight different boxes are all kept', async () => {
      const { role, first, second } = await createClinic({ codes: [ORGANIZATION_READ] });
      const added = MANAGER_CODES.filter((code) => code !== ORGANIZATION_READ).slice(0, 8);
      expect(added).toHaveLength(8);

      expectAllOk(
        await Promise.all(
          added.map((code, index) => (index % 2 === 0 ? first : second).change({ add: [code] })()),
        ),
      );
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ, ...added].sort());
    });

    it('whole-list replaces never fail, and the last one is what stays', async () => {
      const { role, first, second } = await createClinic({ codes: [ORGANIZATION_READ] });

      expectAllOk(
        await sendOverlapping({
          roleId: role.id,
          requests: [
            first.put([ROLE_READ, MEMBERSHIP_READ]),
            second.put([ROLE_READ, API_KEY_READ]),
          ],
        }),
      );
      expect(await storedCodes(role.id)).toEqual([API_KEY_READ, ROLE_READ].sort());

      const lists = Array.from({ length: 8 }, (_, index) =>
        [ORGANIZATION_READ, ROLE_READ, MANAGER_CODES[index % 4]!].filter(
          (code, position, codes) => codes.indexOf(code) === position,
        ),
      );
      expectAllOk(
        await Promise.all(
          lists.map((codes, index) => (index % 2 === 0 ? first : second).put(codes)()),
        ),
      );
      expect(lists.map((codes) => [...codes].sort())).toContainEqual(await storedCodes(role.id));
    });

    it('a copied list and a changed box end as one after the other, in either order', async () => {
      const start = [ORGANIZATION_READ, MEMBERSHIP_READ];
      const copied = [ORGANIZATION_READ, API_KEY_READ];
      const { role, first, second } = await createClinic({ codes: start });
      const copy = first.put(copied);
      const tick = second.change({ add: [ROLE_READ], remove: [ORGANIZATION_READ] });
      const copyThenTick = [API_KEY_READ, ROLE_READ].sort();
      const tickThenCopy = [...copied].sort();

      expectAllOk(await sendOverlapping({ roleId: role.id, requests: [copy, tick] }));
      expect(await storedCodes(role.id)).toEqual(copyThenTick);

      expectAllOk(
        await first
          .put(start)()
          .then((response) => [response]),
      );
      expectAllOk(await sendOverlapping({ roleId: role.id, requests: [tick, copy] }));
      expect(await storedCodes(role.id)).toEqual(tickThenCopy);

      expectAllOk(
        await first
          .put(start)()
          .then((response) => [response]),
      );
      expectAllOk(await Promise.all([copy(), tick()]));
      expect([copyThenTick, tickThenCopy]).toContainEqual(await storedCodes(role.id));
    });

    it('a role deleted meanwhile is a 404 for the change and the replace, and keeps its rows', async () => {
      const { role, first, second } = await createClinic({ codes: [ORGANIZATION_READ] });

      const responses = await sendOverlapping({
        roleId: role.id,
        isRoleDeleted: true,
        requests: [first.change({ add: [ROLE_READ] }), second.put([ROLE_READ])],
      });
      expect(responses.map((response) => response.statusCode)).toEqual([404, 404]);
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ]);
    });

    it('a delete over HTTP that comes first leaves the change a 404', async () => {
      const { role, first, second } = await createClinic({ codes: [ORGANIZATION_READ] });

      const responses = await sendOverlapping({
        roleId: role.id,
        requests: [
          () =>
            injectAuthenticated(app, {
              method: 'DELETE',
              url: testApiPath(`/tenancy/organization/roles/${role.public_id}?reason=mistake`),
              token: first.token,
            }),
          second.change({ add: [ROLE_READ] }),
        ],
      });
      expect(responses.map((response) => response.statusCode)).toEqual([204, 404]);
    });
  });

  it('a delete that waited for a save sees the member the role got meanwhile, and is refused', async () => {
    const { role, first } = await createClinic({ codes: [ORGANIZATION_READ] });

    const sent: Array<Promise<HttpResponse>> = [];
    await withOperatorTransaction(async (transaction) => {
      await transaction`SELECT id FROM tenancy.roles WHERE id = ${role.id} FOR UPDATE`;
      sent.push(
        injectAuthenticated(app, {
          method: 'DELETE',
          url: testApiPath(`/tenancy/organization/roles/${role.public_id}?reason=mistake`),
          token: first.token,
        }),
      );
      await waitForWaiting(1);
      await transaction`UPDATE tenancy.memberships SET role_id = ${role.id} WHERE user_id = ${first.user.id}`;
    });
    const [deleted] = await Promise.all(sent);
    expect(deleted?.statusCode, deleted?.body).toBe(409);
    expect(deleted?.json()).toMatchObject({ error: { reason: 'role_has_members' } });
  });

  describe('one change', () => {
    it('leaves the other rows as they were, and answers the same list as the GET', async () => {
      const { owner, role, first } = await createClinic({
        codes: [ORGANIZATION_READ, MEMBERSHIP_READ],
      });
      const before = await storedRows(role.id);

      const response = await first.change({
        add: [ROLE_READ, ORGANIZATION_READ],
        remove: [MEMBERSHIP_READ, API_KEY_READ],
      })();
      expectAllOk([response]);

      const after = await storedRows(role.id);
      const find = (rows: typeof after, code: string) =>
        rows.find((row) => row.permission_code === code);
      expect(after).toHaveLength(2);
      expect(find(after, ORGANIZATION_READ)).toEqual(find(before, ORGANIZATION_READ));
      expect(find(after, ORGANIZATION_READ)!.created_by_user_id).toBe(owner.id);
      expect(find(after, ROLE_READ)!.created_by_user_id).toBe(first.user.id);

      const read = await first.get();
      const { data, meta } = read.json() as { data: unknown; meta: { pagination: unknown } };
      expect(response.json()).toMatchObject({ data, meta: { pagination: meta.pagination } });
    });

    it('is a 400 without a code, and with a code in both lists', async () => {
      const { first } = await createClinic({ codes: [] });
      expect((await first.change({})()).statusCode).toBe(400);
      expect((await first.change({ add: [ROLE_READ], remove: [ROLE_READ] })()).statusCode).toBe(
        400,
      );
    });

    it('refuses a code the caller lacks: added, removed or on the role already', async () => {
      const { role, first } = await createClinic({ codes: [ORGANIZATION_READ] });
      for (const change of [{ add: [ORGANIZATION_DELETE] }, { remove: [ORGANIZATION_DELETE] }]) {
        expect((await first.change(change)()).statusCode).toBe(403);
      }
      await getOperatorDatabase()
        .insert(role_permissions)
        .values({ role_id: role.id, permission_code: ORGANIZATION_DELETE });
      expect((await first.change({ add: [ROLE_READ] })()).statusCode).toBe(403);
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_DELETE, ORGANIZATION_READ].sort());
    });

    it('answers an unknown code exactly as the replace does', async () => {
      const { role, first } = await createClinic({ codes: [ORGANIZATION_READ] });
      const changed = await first.change({ add: ['no:such-code'] })();
      const replaced = await first.put([ORGANIZATION_READ, 'no:such-code'])();
      expect(changed.statusCode).toBe(403);
      expect(changed.statusCode).toBe(replaced.statusCode);
      expect((changed.json() as { error: unknown }).error).toEqual(
        (replaced.json() as { error: unknown }).error,
      );
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ]);
    });

    it("refuses a locked role and the owner's main role", async () => {
      const { ownerRole, role, first } = await createClinic({ codes: [ORGANIZATION_READ] });
      await getOperatorDatabase()
        .update(roles)
        .set({ is_locked: true })
        .where(eq(roles.id, role.id));

      const locked = await first.change({ add: [ROLE_READ] })();
      expect(locked.statusCode).toBe(403);
      expect(locked.json()).toMatchObject({ error: { reason: 'role_locked' } });
      const fixed = await first.change({ remove: [ROLE_READ] }, ownerRole.public_id)();
      expect(fixed.statusCode).toBe(403);
      expect(fixed.json()).toMatchObject({ error: { reason: 'owner_role_fixed' } });
      expect(await storedCodes(role.id)).toEqual([ORGANIZATION_READ]);
      expect(await storedCodes(ownerRole.id)).toEqual([...MANAGER_CODES].sort());
    });

    it("answers 404 for another clinic's role", async () => {
      const { first } = await createClinic({ codes: [] });
      const other = await createClinic({ codes: [ORGANIZATION_READ] });
      const response = await first.change({ add: [ROLE_READ] }, other.role.public_id)();
      expect(response.statusCode).toBe(404);
      expect(await storedCodes(other.role.id)).toEqual([ORGANIZATION_READ]);
    });
  });
});
