import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import {
  injectAuthenticated,
  injectUnauthenticated,
} from '@/tests/helpers/test-http-inject.helper.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { createTestOrganization } from '@/tests/factories/organization.factory.js';
import { createTestBranch, grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { operatorQuery, withOperatorTransaction } from '@/tests/helpers/operator-database.js';
import {
  seedPermissions,
  createRoleWithPermissions,
  createMembership,
} from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { TENANCY_PERMISSIONS } from '@/domains/tenancy/tenancy.permissions.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { eq } from 'drizzle-orm';
import { getOperatorDatabase } from '@/tests/helpers/operator-database.js';
import { memberships } from '@/domains/tenancy/sub-domains/membership/membership.schema.js';
import { MEMBERSHIP_STATUS } from '@/domains/tenancy/sub-domains/membership/membership.constants.js';

const ALL_BRANCH_PERMISSIONS = Object.values(APP_PERMISSIONS);
const UNKNOWN_BRANCH_ID = 'brn_aaaaaaaaaaaaaaaaaaaaa';

const VALID_BRANCH = {
  name: 'Adajan',
  address_line_one: '12 Anand Mahal Road',
  area: 'Adajan',
  city: 'Surat',
  postal_code: '395009',
  phone: '+919825012345',
  email: 'adajan@example.com',
};

type BranchBody = { data: Record<string, unknown> };
type BranchListBody = { data: Array<Record<string, unknown>> };

describe('Branches — Integration', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    ({ app } = await createTestApp());
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanupDatabase();
    await seedPermissions([TENANCY_PERMISSIONS.ORGANIZATION_READ, ...ALL_BRANCH_PERMISSIONS]);
  });

  type Organization = Awaited<ReturnType<typeof createTestOrganization>>;

  /** A member of `organization` holding `permissionCodes` (organization:read always). */
  async function memberWith(permissionCodes: readonly string[], organization: Organization) {
    const user = await createTestUser();
    const role = await createRoleWithPermissions({
      organizationId: organization.id,
      permissionCodes: [TENANCY_PERMISSIONS.ORGANIZATION_READ, ...permissionCodes],
    });
    const membership = await createMembership({
      userId: user.id,
      organizationId: organization.id,
      roleId: role.id,
    });
    const token = await generateTestToken({
      userId: user.public_id,
      organizationPublicId: organization.public_id,
    });
    return { user, membership, token };
  }

  /** An organization with an admin holding every branch code. */
  async function adminContext() {
    const owner = await createTestUser();
    const organization = await createTestOrganization({ ownerUserId: owner.id });
    const admin = await memberWith(ALL_BRANCH_PERMISSIONS, organization);
    return { organization, admin, token: admin.token };
  }

  describe('GET /app/branches/my', () => {
    it('returns 401 without authentication', async () => {
      const response = await injectUnauthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches/my'),
      });
      expect(response.statusCode).toBe(401);
    });

    it('gives a member only the active branches they work in', async () => {
      const { organization } = await adminContext();
      const staff = await memberWith([], organization);
      const assigned = await createTestBranch({ organizationId: organization.id, name: 'Vesu' });
      await createTestBranch({ organizationId: organization.id, name: 'Adajan', isMain: true });
      const inactive = await createTestBranch({
        organizationId: organization.id,
        name: 'Closed',
        isActive: false,
      });
      for (const branch of [assigned, inactive]) {
        await grantTestBranchMember({
          branchId: branch.id,
          membershipId: staff.membership.id,
          organizationId: organization.id,
        });
      }

      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches/my'),
        token: staff.token,
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as BranchListBody;
      expect(body.data.map((branch) => branch.id)).toEqual([assigned.public_id]);
      expect(Object.keys(body.data[0]!).sort()).toEqual(
        [
          'address_line_one',
          'address_line_two',
          'area',
          'city',
          'closes_at',
          'default_doctor_membership_id',
          'default_front_desk_membership_id',
          'default_pharmacist_membership_id',
          'default_therapist_membership_id',
          'gst_number',
          'id',
          'is_main',
          'name',
          'opens_at',
          'phone',
          'postal_code',
          'review_link',
          'state',
          'tone',
          'working_days',
        ].sort(),
      );
    });

    it("gives every member the branch's Google review link — null until it has one (feat-payment-celebration BR1)", async () => {
      const { organization, token } = await adminContext();
      const staff = await memberWith([], organization);
      const branch = await createTestBranch({ organizationId: organization.id, name: 'Vesu' });
      await grantTestBranchMember({
        branchId: branch.id,
        membershipId: staff.membership.id,
        organizationId: organization.id,
      });
      const readMine = async () => {
        const response = await injectAuthenticated(app, {
          method: 'GET',
          url: testApiPath('/app/branches/my'),
          token: staff.token,
        });
        expect(response.statusCode).toBe(200);
        return (response.json() as BranchListBody).data[0];
      };
      const saveReviewLink = async (review_link: string | null) => {
        const response = await injectAuthenticated(app, {
          method: 'PATCH',
          url: testApiPath(`/app/branches/${branch.public_id}`),
          token,
          payload: { review_link },
        });
        expect(response.statusCode).toBe(200);
      };
      const reviewLink = 'https://g.page/r/CQvesubranchEAE/review';

      expect(await readMine()).toMatchObject({ id: branch.public_id, review_link: null });

      await saveReviewLink(reviewLink);
      expect(await readMine()).toMatchObject({ id: branch.public_id, review_link: reviewLink });

      await saveReviewLink(null);
      expect(await readMine()).toMatchObject({ id: branch.public_id, review_link: null });
    });

    it("gives every member the branch's address, phone and GSTIN — a printed bill's header (D81)", async () => {
      const { organization, token } = await adminContext();
      const staff = await memberWith([], organization);
      const branch = await createTestBranch({ organizationId: organization.id, name: 'Vesu' });
      await grantTestBranchMember({
        branchId: branch.id,
        membershipId: staff.membership.id,
        organizationId: organization.id,
      });
      const changed = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
        payload: { gst_number: '24ABCDE1234F1Z5', address_line_two: 'Near the lake' },
      });
      expect(changed.statusCode).toBe(200);

      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches/my'),
        token: staff.token,
      });

      expect(response.statusCode).toBe(200);
      const [mine] = (response.json() as BranchListBody).data;
      expect(mine).toMatchObject({
        id: branch.public_id,
        address_line_one: '1 Main Road',
        address_line_two: 'Near the lake',
        area: 'Adajan',
        city: 'Surat',
        state: 'Gujarat',
        postal_code: '395009',
        phone: '+919800000000',
        gst_number: '24ABCDE1234F1Z5',
      });
    });

    it("gives a front desk member the branch's default doctor — null when unset or no longer active (#199)", async () => {
      const { organization, token } = await adminContext();
      const frontDesk = await memberWith([], organization);
      const doctor = await memberWith([], organization);
      const branch = await createTestBranch({ organizationId: organization.id, name: 'Main' });
      for (const member of [frontDesk, doctor]) {
        await grantTestBranchMember({
          branchId: branch.id,
          membershipId: member.membership.id,
          organizationId: organization.id,
        });
      }
      const readMine = async () => {
        const response = await injectAuthenticated(app, {
          method: 'GET',
          url: testApiPath('/app/branches/my'),
          token: frontDesk.token,
        });
        expect(response.statusCode).toBe(200);
        return (response.json() as BranchListBody).data[0];
      };
      const noDefaultStaff = {
        default_doctor_membership_id: null,
        default_front_desk_membership_id: null,
        default_therapist_membership_id: null,
        default_pharmacist_membership_id: null,
      };

      expect(await readMine()).toMatchObject({ id: branch.public_id, ...noDefaultStaff });

      const saved = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
        payload: {
          default_doctor_membership_id: doctor.membership.public_id,
          default_front_desk_membership_id: frontDesk.membership.public_id,
        },
      });
      expect(saved.statusCode).toBe(200);
      expect(await readMine()).toMatchObject({
        id: branch.public_id,
        default_doctor_membership_id: doctor.membership.public_id,
        default_front_desk_membership_id: frontDesk.membership.public_id,
        default_therapist_membership_id: null,
        default_pharmacist_membership_id: null,
      });

      // Old data: the branch still names the doctor, but the doctor is suspended, then removed.
      await getOperatorDatabase()
        .update(memberships)
        .set({ status: MEMBERSHIP_STATUS.SUSPENDED })
        .where(eq(memberships.id, doctor.membership.id));
      expect(await readMine()).toMatchObject({
        default_doctor_membership_id: null,
        default_front_desk_membership_id: frontDesk.membership.public_id,
      });

      await getOperatorDatabase()
        .update(memberships)
        .set({ status: MEMBERSHIP_STATUS.ACTIVE, deleted_at: new Date() })
        .where(eq(memberships.id, doctor.membership.id));
      expect(await readMine()).toMatchObject({
        default_doctor_membership_id: null,
        default_front_desk_membership_id: frontDesk.membership.public_id,
      });
    });

    it('gives a branch reader every active branch, main first', async () => {
      const { organization, token } = await adminContext();
      await createTestBranch({ organizationId: organization.id, name: 'Vesu' });
      const main = await createTestBranch({
        organizationId: organization.id,
        name: 'Adajan',
        isMain: true,
      });

      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches/my'),
        token,
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as BranchListBody;
      expect(body.data.map((branch) => branch.name)).toEqual(['Adajan', 'Vesu']);
      expect(body.data[0]!.id).toBe(main.public_id);
    });
  });

  describe('GET /app/branches', () => {
    it('returns 403 without branch:read', async () => {
      const { organization } = await adminContext();
      const staff = await memberWith([], organization);
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches'),
        token: staff.token,
      });
      expect(response.statusCode).toBe(403);
    });

    it('lists active branches, and inactive ones on request', async () => {
      const { organization, token } = await adminContext();
      await createTestBranch({ organizationId: organization.id, name: 'Adajan', isMain: true });
      await createTestBranch({ organizationId: organization.id, name: 'Old', isActive: false });

      const active = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches'),
        token,
      });
      const all = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches?include_inactive=true'),
        token,
      });

      expect(active.statusCode).toBe(200);
      expect((active.json() as BranchListBody).data.map((branch) => branch.name)).toEqual([
        'Adajan',
      ]);
      expect((all.json() as BranchListBody).data.map((branch) => branch.name)).toEqual([
        'Adajan',
        'Old',
      ]);
    });

    it('returns 400 for an unknown query value', async () => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches?include_inactive=maybe'),
        token,
      });
      expect(response.statusCode).toBe(400);
    });
  });

  describe('GET /app/branches/{branch_id}', () => {
    it('returns the branch with its full details', async () => {
      const { organization, token } = await adminContext();
      const branch = await createTestBranch({ organizationId: organization.id, name: 'Adajan' });
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
      });
      expect(response.statusCode).toBe(200);
      const body = response.json() as BranchBody;
      expect(body.data).toMatchObject({
        id: branch.public_id,
        name: 'Adajan',
        opens_at: '10:00',
        closes_at: '20:00',
        default_doctor_membership_id: null,
      });
      expect(body.data).not.toHaveProperty('organization_id');
    });

    it('returns 404 for an unknown branch', async () => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath(`/app/branches/${UNKNOWN_BRANCH_ID}`),
        token,
      });
      expect(response.statusCode).toBe(404);
    });
  });

  describe('POST /app/branches', () => {
    it('creates a branch and gives its creator access', async () => {
      const { organization } = await adminContext();
      const creator = await memberWith([APP_PERMISSIONS.BRANCH_CREATE], organization);
      const token = creator.token;

      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: {
          ...VALID_BRANCH,
          default_doctor_membership_id: creator.membership.public_id,
        },
      });

      expect(response.statusCode).toBe(200);
      const body = response.json() as BranchBody;
      expect(body.data).toMatchObject({
        name: 'Adajan',
        tone: 'sage',
        state: 'Gujarat',
        working_days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat'],
        default_doctor_membership_id: creator.membership.public_id,
      });
      expect(String(body.data.id)).toMatch(/^brn_[a-z0-9]{21}$/);

      const mine = await injectAuthenticated(app, {
        method: 'GET',
        url: testApiPath('/app/branches/my'),
        token,
      });
      expect((mine.json() as BranchListBody).data.map((branch) => branch.id)).toEqual([
        body.data.id,
      ]);
    });

    it.each([
      ['a five-digit postal code', { postal_code: '39500' }],
      ['a phone without +91', { phone: '9825012345' }],
      ['a landline (a branch phone is a mobile)', { phone: '+912613423637' }],
      ['closing before opening', { opens_at: '20:00', closes_at: '10:00' }],
      ['an unknown field', { colour: 'red' }],
    ])('returns 400 for %s', async (_case, change) => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: { ...VALID_BRANCH, ...change },
      });
      expect(response.statusCode).toBe(400);
    });

    it('says a branch phone must be a mobile when a landline is sent', async () => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: { ...VALID_BRANCH, phone: '+912613423637' },
      });
      expect(response.statusCode).toBe(400);
      const body = response.json() as { error: { errors: { field: string; message: string }[] } };
      expect(body.error.errors).toEqual([
        expect.objectContaining({
          field: 'body.phone',
          message: 'Use +91 and a ten-digit mobile number',
        }),
      ]);
    });

    it('returns 422 without X-Idempotency-Key', async () => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        payload: VALID_BRANCH,
      });
      expect(response.statusCode).toBe(422);
    });

    it('returns 400 for a default staff id that is no member here', async () => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: { ...VALID_BRANCH, default_doctor_membership_id: 'mem_aaaaaaaaaaaaaaaaaaaaa' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 409 for a name already used here, ignoring case', async () => {
      const { organization, token } = await adminContext();
      await createTestBranch({ organizationId: organization.id, name: 'ADAJAN' });
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: VALID_BRANCH,
      });
      expect(response.statusCode).toBe(409);
    });

    it('returns 409 for a second main branch', async () => {
      const { organization, token } = await adminContext();
      await createTestBranch({ organizationId: organization.id, name: 'Vesu', isMain: true });
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: { ...VALID_BRANCH, is_main: true },
      });
      expect(response.statusCode).toBe(409);
    });

    // feat-clinic-setup BR1–BR3 (routes-final §1): a clinic always has a main branch once it has a branch.
    it.each([
      ['without is_main', {}],
      ['with is_main false', { is_main: false }],
    ])("makes a clinic's first branch its main branch, %s", async (_case, change) => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: { ...VALID_BRANCH, ...change },
      });
      expect(response.statusCode).toBe(200);
      expect((response.json() as BranchBody).data.is_main).toBe(true);
    });

    it('keeps a later branch as sent', async () => {
      const { organization, token } = await adminContext();
      await createTestBranch({ organizationId: organization.id, name: 'Vesu', isMain: true });
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token,
        headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
        payload: VALID_BRANCH,
      });
      expect(response.statusCode).toBe(200);
      expect((response.json() as BranchBody).data.is_main).toBe(false);
    });

    it('leaves exactly one main, and no error, when two first branches are created at once', async () => {
      const { token } = await adminContext();
      const responses = await Promise.all(
        ['Adajan', 'Vesu'].map((name) =>
          injectAuthenticated(app, {
            method: 'POST',
            url: testApiPath('/app/branches'),
            token,
            headers: { 'x-idempotency-key': `branch-${randomUUID()}` },
            payload: { ...VALID_BRANCH, name },
          }),
        ),
      );
      expect(responses.map((response) => response.statusCode)).toEqual([200, 200]);
      expect(
        responses.map((response) => (response.json() as BranchBody).data.is_main).sort(),
      ).toEqual([false, true]);
    });

    it('returns 403 without branch:create', async () => {
      const { organization } = await adminContext();
      const reader = await memberWith([APP_PERMISSIONS.BRANCH_READ], organization);
      const response = await injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath('/app/branches'),
        token: reader.token,
        payload: VALID_BRANCH,
      });
      expect(response.statusCode).toBe(403);
    });
  });

  describe('PATCH /app/branches/{branch_id}', () => {
    it('changes the given fields and clears a nullable one', async () => {
      const { organization, token } = await adminContext();
      const branch = await createTestBranch({ organizationId: organization.id, name: 'Adajan' });
      const response = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
        payload: { name: 'Adajan West', gst_number: null, closes_at: '21:30' },
      });
      expect(response.statusCode).toBe(200);
      expect((response.json() as BranchBody).data).toMatchObject({
        name: 'Adajan West',
        gst_number: null,
        closes_at: '21:30',
      });
    });

    it('returns 400 when the stored opening time is not before the new closing time', async () => {
      const { organization, token } = await adminContext();
      const branch = await createTestBranch({ organizationId: organization.id });
      const response = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
        payload: { closes_at: '09:00' },
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 400 for an empty body', async () => {
      const { organization, token } = await adminContext();
      const branch = await createTestBranch({ organizationId: organization.id });
      const response = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
        payload: {},
      });
      expect(response.statusCode).toBe(400);
    });

    it('returns 409 when renamed to a name already used here', async () => {
      const { organization, token } = await adminContext();
      await createTestBranch({ organizationId: organization.id, name: 'Vesu' });
      const branch = await createTestBranch({ organizationId: organization.id, name: 'Adajan' });
      const response = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${branch.public_id}`),
        token,
        payload: { name: 'vesu' },
      });
      expect(response.statusCode).toBe(409);
    });

    it('returns 404 for an unknown branch', async () => {
      const { token } = await adminContext();
      const response = await injectAuthenticated(app, {
        method: 'PATCH',
        url: testApiPath(`/app/branches/${UNKNOWN_BRANCH_ID}`),
        token,
        payload: { name: 'Nowhere' },
      });
      expect(response.statusCode).toBe(404);
    });

    /** How many backends of this database wait on a lock in a statement on `tenancy.memberships`. */
    async function membershipLockWaiters(): Promise<number> {
      const [row] = await operatorQuery<Array<{ waiting: number }>>`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query LIKE '%memberships%'`;
      return Number(row?.waiting ?? 0);
    }

    // S3d review: each save used to hold its default staff `FOR SHARE`, then its team `FOR NO KEY
    // UPDATE` — two saves naming the same member both held SHARE and waited for each other (40P01).
    it.each([1, 2, 3, 4, 5])(
      'two saves at once naming the same default staff on the team: both 200, never a deadlock (run %i)',
      async () => {
        const { organization, token } = await adminContext();
        // The lower id is the one held below: both saves queue on it, already holding what came before.
        const first = await memberWith([APP_PERMISSIONS.BRANCH_READ], organization);
        const staff = await memberWith([APP_PERMISSIONS.BRANCH_READ], organization);
        expect(first.membership.id).toBeLessThan(staff.membership.id);
        const branch = await createTestBranch({ organizationId: organization.id });
        const save = () =>
          injectAuthenticated(app, {
            method: 'PATCH',
            url: testApiPath(`/app/branches/${branch.public_id}`),
            token,
            payload: {
              membership_ids: [first.membership.public_id, staff.membership.public_id],
              default_doctor_membership_id: staff.membership.public_id,
            },
          });
        let saves: Promise<Awaited<ReturnType<typeof save>>[]> | undefined;
        await withOperatorTransaction(async (holder) => {
          await holder`
            SELECT id FROM tenancy.memberships WHERE id = ${first.membership.id} FOR NO KEY UPDATE`;
          saves = Promise.all([save(), save()]);
          const deadline = Date.now() + 10_000;
          while ((await membershipLockWaiters()) < 2) {
            if (Date.now() > deadline) throw new Error('the two saves never both waited');
            await new Promise((resolve) => setTimeout(resolve, 25));
          }
        });
        const responses = (await saves) ?? [];
        expect(
          responses.map((response) => response.statusCode),
          responses.map((response) => response.body).join('\n'),
        ).toEqual([200, 200]);
        for (const response of responses) {
          expect((response.json() as BranchBody).data.default_doctor_membership_id).toBe(
            staff.membership.public_id,
          );
        }
      },
    );
  });
});
