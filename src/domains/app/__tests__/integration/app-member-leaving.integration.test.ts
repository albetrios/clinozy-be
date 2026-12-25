import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/** One write that makes a member the owner (or a handler) of a record. */
interface Assignment {
  name: string;
  /** The member who is given the record, and leaves. */
  member: AppFixtureRole;
  send: (membershipPublicId: string) => ReturnType<AppFlow['call']>;
  /** How many records name the member as owner now. */
  countOwned: (membershipPublicId: string) => Promise<number>;
}

/**
 * A record given to a member who is leaving at that moment. The leave step gives back what the
 * member owns, then commits; an assignment that read them as live before that commit used to write
 * afterwards, and the record belonged to nobody who could open it. The write now keeps the member's
 * row `FOR SHARE`, so one of the two always waits for the other.
 */
describe('A record given to a member who is leaving — integration', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let contact = '';
  let lead = '';
  let task = '';

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Ira',
      phones: [{ phone: '+919812345601', is_primary: true }],
    });
    contact = owner.last('.data.id');
    await owner.expect(200, 'a lead in the pool', 'POST', '/app/leads', {
      contact_id: contact,
      branch_id: fixture.branches.vesu,
      source: 'walk_in',
    });
    lead = owner.last('.data.id');
    await owner.expect(200, 'a task in a queue', 'POST', '/app/tasks', {
      title: 'Call back',
      due_at: `${calendarDay(fixture, 1)}T10:00:00.000Z`,
      owner_role: 'admin',
    });
    task = owner.last('.data.id');
  });

  afterAll(async () => {
    await app.close();
  });

  it('a lead claimed by a member who is being removed is refused', async () => {
    const { membershipPublicId } = fixture.members.pharmacist;
    await operatorQuery`
      UPDATE tenancy.memberships SET role_id = (
        SELECT role_id FROM tenancy.memberships WHERE public_id = ${fixture.members.admin.membershipPublicId}
      ) WHERE public_id = ${membershipPublicId}`;
    let sent: ReturnType<AppFlow['call']> | undefined;
    await withOperatorTransaction(async (transaction) => {
      await transaction`
        UPDATE tenancy.memberships SET deleted_at = now(), delete_reason = 'mistake'
        WHERE public_id = ${membershipPublicId}`;
      sent = new AppFlow(app, fixture)
        .as('pharmacist')
        .call('POST', `/app/leads/${lead}/claim`, {});
      await waitForLockWait({
        tableName: 'memberships',
        failureMessage: 'the claim did not wait for the leaving member',
      });
    });
    expect((await sent!).status).toBe(403);
  });

  const call = (...request: Parameters<AppFlow['call']>) =>
    new AppFlow(app, fixture).as('owner').call(...request);

  async function count(rows: Promise<{ owned: number }[]>): Promise<number> {
    return Number((await rows)[0]?.owned ?? 0);
  }

  /** Each write with two members: one leaves first, the other races the write for real. */
  const assignments = (
    members: Record<'lead' | 'task' | 'contact', AppFixtureRole>,
  ): Assignment[] => [
    {
      name: "a lead's owner",
      member: members.lead,
      send: (membership) =>
        call('PATCH', `/app/leads/${lead}`, { owner_membership_id: membership }),
      countOwned: (membership) =>
        count(
          operatorQuery<{ owned: number }[]>`
            SELECT count(*)::int AS owned FROM app.leads
            JOIN tenancy.memberships ON memberships.id = leads.owner_membership_id
            WHERE memberships.public_id = ${membership}`,
        ),
    },
    {
      name: "a task's owner",
      member: members.task,
      send: (membership) =>
        call('POST', `/app/tasks/${task}/reassign`, { owner_membership_id: membership }),
      countOwned: (membership) =>
        count(
          operatorQuery<{ owned: number }[]>`
            SELECT count(*)::int AS owned FROM app.tasks
            JOIN tenancy.memberships ON memberships.id = tasks.owner_membership_id
            WHERE memberships.public_id = ${membership}`,
        ),
    },
    {
      name: 'who handles a contact',
      member: members.contact,
      send: (membership) =>
        call('PUT', `/app/contacts/${contact}/members`, { membership_ids: [membership] }),
      countOwned: (membership) =>
        count(
          operatorQuery<{ owned: number }[]>`
            SELECT count(*)::int AS owned FROM app.contact_members
            JOIN tenancy.memberships ON memberships.id = contact_members.membership_id
            WHERE memberships.public_id = ${membership}`,
        ),
    },
  ];

  it.each(assignments({ lead: 'counsellor', task: 'front_desk', contact: 'therapist' }))(
    'the member leaves first: $name waits for it and answers 400',
    async ({ member, send, countOwned }) => {
      const membership = fixture.members[member].membershipPublicId;
      let sent: ReturnType<Assignment['send']> | undefined;
      await withOperatorTransaction(async (transaction) => {
        await transaction`
          UPDATE tenancy.memberships SET deleted_at = now(), delete_reason = 'mistake'
          WHERE public_id = ${membership}`;
        sent = send(membership);
        await waitForLockWait({
          tableName: 'memberships',
          failureMessage: 'the write did not wait for the leaving member',
        });
      });

      expect((await sent!).status).toBe(400);
      expect(await countOwned(membership)).toBe(0);
    },
  );

  it("the member leaves first: a branch's default staff waits for it and answers 400", async () => {
    const { membershipPublicId } = fixture.members.pharmacist;
    await operatorQuery`
      UPDATE tenancy.memberships SET deleted_at = NULL, delete_reason = NULL
      WHERE public_id = ${membershipPublicId}`;
    let sent: ReturnType<AppFlow['call']> | undefined;
    await withOperatorTransaction(async (transaction) => {
      await transaction`
        UPDATE tenancy.memberships SET deleted_at = now(), delete_reason = 'mistake'
        WHERE public_id = ${membershipPublicId}`;
      sent = call('PATCH', `/app/branches/${fixture.branches.vesu}`, {
        default_pharmacist_membership_id: membershipPublicId,
      });
      await waitForLockWait({
        tableName: 'memberships',
        failureMessage: 'the branch did not wait for the leaving member',
      });
    });

    expect((await sent!).status).toBe(400);
  });

  it.each(assignments({ lead: 'doctor', task: 'accountant', contact: 'marketing' }))(
    'sent at once with the removal: $name never stays with the ended member',
    async ({ member, send, countOwned }) => {
      const membership = fixture.members[member].membershipPublicId;
      const [assigned, removed] = await Promise.all([
        send(membership),
        call('DELETE', `/tenancy/organization/memberships/${membership}?reason=mistake`),
      ]);

      expect(removed.status).toBe(204);
      expect([200, 400]).toContain(assigned.status);
      expect(await countOwned(membership)).toBe(0);
    },
  );
});
