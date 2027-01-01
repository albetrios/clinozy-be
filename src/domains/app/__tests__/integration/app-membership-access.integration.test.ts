import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  AppFlow,
  type AppFlowResponse,
  calendarDay,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import { releaseLostTaskAccess } from '@/domains/app/sub-domains/tasks/tasks.access-release.js';
import { generateTestToken } from '@/tests/helpers/test-auth.js';
import { generatePublicId } from '@/shared/utils/identity/public-id.util.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/** A task's owner as the database holds it. */
interface TaskOwner {
  owner: string | null;
  owner_role: string | null;
  priority: string;
  due_minutes: number;
  due_local: string;
}

/**
 * Who may own a task (iteration 21 — QA #136, #171): a task's owner is an active member with a role
 * that sees tasks and access to the task's branch. A call-back for an unhappy patient goes to the
 * Doctor queue when the visit's doctor cannot work it; a role change, a pause or a lost branch hands
 * the member's open tasks to a queue with an owner-change row and a notice to the owner; an owner
 * who cannot see the branch is refused; the rules run heals an already stuck task.
 */
describe('Who may own a task — integration', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let patient = '';
  let contact = '';
  let adajanLead = '';
  let vesuLead = '';

  const member = (role: AppFixtureRole) => fixture.members[role];
  const due = `${new Date(Date.now() + 86_400_000).toISOString()}`;

  let visits = 0;

  /** A completed visit of the patient with `doctor` at `branch`, a day apart each — its public id. */
  async function visit(doctorMembershipId: number, branchId: number): Promise<string> {
    const publicId = generatePublicId('appointment');
    visits += 1;
    await operatorQuery`
      INSERT INTO app.appointments (public_id, organization_id, contact_id, branch_id,
        doctor_membership_id, appointment_date, start_time, duration_minutes, service_label, status,
        checked_in_at, completed_at)
      SELECT ${publicId}, c.organization_id, c.id, ${branchId}, ${doctorMembershipId},
        ${calendarDay(fixture, -visits)}::date, '10:00'::time, 30, 'Consultation', 'completed',
        now() - interval '1 day', now() - interval '1 day'
      FROM app.contacts c WHERE c.public_id = ${contact}`;
    return publicId;
  }

  /** The call-back the rules opened for a record column. */
  async function callBack(column: string, publicId: string): Promise<TaskOwner | undefined> {
    const table = column === 'patient_check_in_id' ? 'patient_check_ins' : 'patient_reviews';
    const rows = await operatorQuery.unsafe<TaskOwner[]>(
      `SELECT m.public_id AS owner, t.owner_role, t.priority,
         round(extract(epoch from (t.due_at - t.created_at)) / 60)::int AS due_minutes,
         to_char(t.due_at at time zone o.timezone, 'HH24:MI') AS due_local
       FROM app.tasks t JOIN tenancy.organizations o ON o.id = t.organization_id
       LEFT JOIN tenancy.memberships m ON m.id = t.owner_membership_id
       WHERE t.rule_key = 'call_back' AND t.${column} = (SELECT id FROM app.${table} WHERE public_id = $1)`,
      [publicId],
    );
    return rows[0];
  }

  /** The unhappy call-back opened for a visit. */
  async function visitCallBack(appointment: string): Promise<TaskOwner | undefined> {
    const rows = await operatorQuery<TaskOwner[]>`
      SELECT m.public_id AS owner, t.owner_role, t.priority,
        round(extract(epoch from (t.due_at - t.created_at)) / 60)::int AS due_minutes,
        to_char(t.due_at at time zone o.timezone, 'HH24:MI') AS due_local
      FROM app.tasks t JOIN tenancy.organizations o ON o.id = t.organization_id
      LEFT JOIN tenancy.memberships m ON m.id = t.owner_membership_id
      WHERE t.rule_key = 'call_back'
        AND t.appointment_id = (SELECT id FROM app.appointments WHERE public_id = ${appointment})`;
    return rows[0];
  }

  /** The three ways an unhappy patient opens a call-back for the visit's doctor. */
  async function openCallBacks(appointment: string): Promise<(TaskOwner | undefined)[]> {
    await owner.expect(200, 'a worse check-in', 'POST', `/app/patients/${patient}/check-ins`, {
      feel: 'worse',
      score: 2,
      context: 'Burning skin',
      appointment_id: appointment,
    });
    const checkIn = await callBack('patient_check_in_id', owner.last('.data.id'));
    await owner.expect(200, 'a one-star review', 'POST', `/app/patients/${patient}/reviews`, {
      source: 'google',
      rating: 1,
      appointment_id: appointment,
    });
    const review = await callBack('patient_review_id', owner.last('.data.id'));
    const feedback = generatePublicId('task');
    await operatorQuery`
      INSERT INTO app.tasks (public_id, organization_id, kind, rule_key, title, owner_role,
        contact_id, appointment_id, branch_id, due_at)
      SELECT ${feedback}, a.organization_id, 'rule', 'feedback', 'Ask how the visit was',
        'front_desk', a.contact_id, a.id, a.branch_id, now()
      FROM app.appointments a WHERE a.public_id = ${appointment}`;
    await owner.expect(200, 'unhappy', 'POST', `/app/tasks/${feedback}/resolve`, {
      outcome: 'unhappy',
    });
    return [checkIn, review, await visitCallBack(appointment)];
  }

  /** An open task's owner and queue. */
  async function taskOwner(task: string): Promise<string> {
    const [row] = await operatorQuery<{ state: string }[]>`
      SELECT coalesce(m.public_id, '-') || ',' || coalesce(t.owner_role, '-') AS state
      FROM app.tasks t LEFT JOIN tenancy.memberships m ON m.id = t.owner_membership_id
      WHERE t.public_id = ${task}`;
    return row?.state ?? '';
  }

  /** The owner-change rows the server wrote for a task (no changer), oldest first. */
  async function releases(task: string): Promise<string[]> {
    const rows = await operatorQuery<{ change: string }[]>`
      SELECT coalesce(m.public_id, '-') || '>' || coalesce(c.to_role, '-') AS change
      FROM app.task_owner_changes c
      JOIN app.tasks t ON t.id = c.task_id
      LEFT JOIN tenancy.memberships m ON m.id = c.from_membership_id
      WHERE t.public_id = ${task} AND c.changed_by_membership_id IS NULL
      ORDER BY c.id`;
    return rows.map((row) => row.change);
  }

  /** The in-app notices of released tasks a member (the owner by default) has. */
  async function releaseNotices(role: AppFixtureRole = 'owner'): Promise<number> {
    const [row] = await operatorQuery<{ count: number }[]>`
      SELECT count(*)::int AS count FROM notify.notifications
      WHERE user_id = ${member(role).userId} AND type = 'task.released'`;
    return row?.count ?? 0;
  }

  /** A task made by hand for a member, on a lead (its branch) or on nothing. */
  async function taskFor(role: AppFixtureRole, lead?: string): Promise<string> {
    await owner.expect(200, `a task for ${role}`, 'POST', '/app/tasks', {
      title: `For ${role}`,
      due_at: due,
      owner_membership_id: member(role).membershipPublicId,
      ...(lead === undefined ? {} : { lead_id: lead }),
    });
    return owner.last('.data.id');
  }

  /** PATCH a membership as the owner. */
  function editMember(role: AppFixtureRole, body: Record<string, unknown>) {
    return owner.expect(
      200,
      `edit ${role}`,
      'PATCH',
      `/tenancy/organization/memberships/${member(role).membershipPublicId}`,
      body,
    );
  }

  /** One run of the task rules for the fixture organization. */
  async function runTaskRules(): Promise<void> {
    const organizationPublicId = fixture.organization.publicId;
    await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Nila',
      phones: [{ phone: '+919812300401', is_primary: true }],
    });
    contact = owner.last('.data.id');
    await owner.expect(200, 'her patient file', 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: fixture.branches.vesu,
    });
    patient = owner.last('.data.id');
    for (const [branch, phone] of [
      ['adajan', '+919812300402'],
      ['vesu', '+919812300403'],
    ] as const) {
      await owner.expect(200, `a ${branch} contact`, 'POST', '/app/contacts', {
        first_name: `Lead ${branch}`,
        phones: [{ phone, is_primary: true }],
      });
      await owner.expect(200, `a ${branch} lead`, 'POST', '/app/leads', {
        contact_id: owner.last('.data.id'),
        branch_id: fixture.branches[branch],
        source: 'walk_in',
      });
      if (branch === 'adajan') adajanLead = owner.last('.data.id');
      else vesuLead = owner.last('.data.id');
    }
  });

  afterAll(async () => {
    await app.close();
  });

  describe('#136 the call-back for an unhappy patient', () => {
    it('an active doctor who sees the branch keeps it — urgent, with its due time', async () => {
      const appointment = await visit(member('doctor').membershipId, fixture.branchIds.vesu);
      const [checkIn, review, unhappy] = await openCallBacks(appointment);
      const doctor = member('doctor').membershipPublicId;
      expect(checkIn).toMatchObject({ owner: doctor, owner_role: null, priority: 'high' });
      expect(checkIn?.due_minutes).toBe(180);
      expect(review).toMatchObject({ owner: doctor, owner_role: null, priority: 'high' });
      expect(review?.due_minutes).toBe(240);
      expect(unhappy).toMatchObject({ owner: doctor, priority: 'high', due_local: '18:00' });
    });

    /** A change to the fixture doctor, and its undo. */
    interface DoctorCase {
      name: string;
      branch: 'vesu' | 'adajan';
      change: (doctorId: number) => Promise<unknown>;
      undo: (doctorId: number) => Promise<unknown>;
    }
    const nothing = async () => undefined;
    const cases: DoctorCase[] = [
      {
        name: 'removed',
        branch: 'vesu',
        change: (id) =>
          operatorQuery`UPDATE tenancy.memberships SET deleted_at = now(), delete_reason = 'mistake' WHERE id = ${id}`,
        undo: (id) =>
          operatorQuery`UPDATE tenancy.memberships SET deleted_at = NULL, delete_reason = NULL WHERE id = ${id}`,
      },
      {
        name: 'paused',
        branch: 'vesu',
        change: (id) =>
          operatorQuery`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${id}`,
        undo: (id) =>
          operatorQuery`UPDATE tenancy.memberships SET status = 'active' WHERE id = ${id}`,
      },
      {
        name: 'on a role without tasks',
        branch: 'vesu',
        change: (id) =>
          operatorQuery`UPDATE tenancy.memberships SET role_id = (SELECT id FROM tenancy.roles WHERE public_id = ${fixture.roles.accountant}) WHERE id = ${id}`,
        undo: (id) =>
          operatorQuery`UPDATE tenancy.memberships SET role_id = (SELECT id FROM tenancy.roles WHERE public_id = ${fixture.roles.doctor}) WHERE id = ${id}`,
      },
      { name: 'working at another branch', branch: 'adajan', change: nothing, undo: nothing },
    ];

    it.each(cases)(
      'a doctor $name: the call-backs wait in the Doctor queue, urgent, same due',
      async ({ branch, change, undo }) => {
        const doctor = member('doctor');
        const appointment = await visit(doctor.membershipId, fixture.branchIds[branch]);
        await change(doctor.membershipId);
        let callBacks: (TaskOwner | undefined)[] = [];
        try {
          callBacks = await openCallBacks(appointment);
        } finally {
          await undo(doctor.membershipId);
        }
        const [checkIn, review, unhappy] = callBacks;
        expect(checkIn).toMatchObject({ owner: null, owner_role: 'doctor', priority: 'high' });
        expect(checkIn?.due_minutes).toBe(180);
        expect(review).toMatchObject({ owner: null, owner_role: 'doctor', priority: 'high' });
        expect(review?.due_minutes).toBe(240);
        expect(unhappy).toMatchObject({
          owner: null,
          owner_role: 'doctor',
          priority: 'high',
          due_local: '18:00',
        });
        const [kept] = await operatorQuery<{ doctor: number }[]>`
          SELECT doctor_membership_id::int AS doctor FROM app.appointments WHERE public_id = ${appointment}`;
        expect(kept?.doctor, 'the old visit keeps its doctor').toBe(doctor.membershipId);
      },
    );
  });

  describe('#171 open tasks follow what their owner may see', () => {
    it('an owner who cannot see the branch is refused on create, reassign and next', async () => {
      const doctor = member('doctor').membershipPublicId;
      const created = await owner.call('POST', '/app/tasks', {
        title: 'Adajan follow-up',
        due_at: due,
        owner_membership_id: doctor,
        lead_id: adajanLead,
      });
      expect(created.status).toBe(400);
      expect(owner.last('[.error.errors[].field] | join(",")')).toBe('owner_membership_id');

      await owner.expect(200, 'an Adajan task in a queue', 'POST', '/app/tasks', {
        title: 'Adajan follow-up',
        due_at: due,
        owner_role: 'admin',
        lead_id: adajanLead,
      });
      const task = owner.last('.data.id');
      const reassigned = await owner.call('POST', `/app/tasks/${task}/reassign`, {
        owner_membership_id: doctor,
      });
      expect(reassigned.status).toBe(400);
      expect(owner.last('[.error.errors[].field] | join(",")')).toBe('owner_membership_id');
      expect(await taskOwner(task)).toBe('-,admin');

      const next = await owner.call('POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
        next: { title: 'Again', due_at: due, owner_membership_id: doctor },
      });
      expect(next.status).toBe(400);
      expect(owner.last('[.error.errors[].field] | join(",")')).toBe('next.owner_membership_id');
    });

    it('Counsellor → Front desk (both see tasks): nothing moves', async () => {
      const task = await taskFor('counsellor');
      await editMember('counsellor', { role_ids: [fixture.roles.front_desk] });
      expect(await taskOwner(task)).toBe(`${member('counsellor').membershipPublicId},-`);
      await editMember('counsellor', { role_ids: [fixture.roles.counsellor] });
      expect(await releases(task)).toEqual([]);
    });

    it('Counsellor → Accountant: open tasks go to the Counsellor queue, "was" them, the owner is told', async () => {
      const notices = await releaseNotices();
      const task = await taskFor('counsellor');
      await editMember('counsellor', { role_ids: [fixture.roles.accountant] });
      expect(await taskOwner(task)).toBe('-,counsellor');
      expect(await releases(task)).toEqual([
        `${member('counsellor').membershipPublicId}>counsellor`,
      ]);
      expect(await releaseNotices()).toBe(notices + 1);
      // The same change again moves nothing and writes nothing.
      await editMember('counsellor', { role_ids: [fixture.roles.accountant] });
      expect(await releases(task)).toHaveLength(1);
      expect(await releaseNotices()).toBe(notices + 1);
      await editMember('counsellor', { role_ids: [fixture.roles.counsellor] });
    });

    it('a lost branch moves only that branch’s tasks', async () => {
      const { vesu, adajan } = fixture.branches;
      await editMember('front_desk', { branch_ids: [vesu, adajan] });
      const atAdajan = await taskFor('front_desk', adajanLead);
      const atVesu = await taskFor('front_desk', vesuLead);
      const anywhere = await taskFor('front_desk');
      await editMember('front_desk', { branch_ids: [vesu] });
      expect(await taskOwner(atAdajan)).toBe('-,front_desk');
      expect(await releases(atAdajan)).toHaveLength(1);
      const frontDesk = member('front_desk').membershipPublicId;
      expect(await taskOwner(atVesu)).toBe(`${frontDesk},-`);
      expect(await taskOwner(anywhere)).toBe(`${frontDesk},-`);
      await editMember('front_desk', { branch_ids: [vesu] });
      expect(await releases(atAdajan)).toHaveLength(1);
    });

    it('PUT branch members dropping a member moves their tasks at that branch', async () => {
      const therapist = member('therapist').membershipPublicId;
      await owner.expect(
        200,
        'therapist works at Adajan',
        'PUT',
        `/app/branches/${fixture.branches.adajan}/members`,
        {
          membership_ids: [therapist],
        },
      );
      const task = await taskFor('therapist', adajanLead);
      await owner.expect(
        200,
        'nobody works at Adajan',
        'PUT',
        `/app/branches/${fixture.branches.adajan}/members`,
        {
          membership_ids: [],
        },
      );
      expect(await taskOwner(task)).toBe('-,therapist');
      expect(await releases(task)).toEqual([`${therapist}>therapist`]);
    });

    it('a branch edit with membership_ids dropping a member moves their tasks at that branch', async () => {
      const therapist = member('therapist').membershipPublicId;
      const adajan = fixture.branches.adajan;
      await owner.expect(200, 'therapist at Adajan', 'PATCH', `/app/branches/${adajan}`, {
        membership_ids: [therapist],
      });
      const task = await taskFor('therapist', adajanLead);
      await owner.expect(200, 'nobody at Adajan', 'PATCH', `/app/branches/${adajan}`, {
        membership_ids: [],
      });
      expect(await taskOwner(task)).toBe('-,therapist');
    });

    it('a role losing task:read hands its members’ tasks on', async () => {
      const task = await taskFor('counsellor');
      const permissions = `/tenancy/organization/roles/${fixture.roles.counsellor}/permissions`;
      await owner.expect(200, 'Counsellor loses task:read', 'PATCH', permissions, {
        remove_permission_codes: ['task:read'],
      });
      const [state] = [await taskOwner(task)];
      await owner.expect(200, 'Counsellor gets task:read back', 'PATCH', permissions, {
        add_permission_codes: ['task:read'],
      });
      // Nobody on Counsellor sees tasks now, and a hand-made task has no rule queue: Admin's.
      expect(state).toBe('-,admin');
      expect(await releases(task)).toHaveLength(1);
    });

    it('a restored task whose owner was removed comes back with no owner', async () => {
      const task = await taskFor('pharmacist');
      await owner.expect(204, 'delete it', 'DELETE', `/app/tasks/${task}?reason=mistake`);
      await operatorQuery`
        UPDATE tenancy.memberships SET deleted_at = now(), delete_reason = 'mistake'
        WHERE id = ${member('pharmacist').membershipId}`;
      try {
        await owner.expect(200, 'restore it', 'POST', `/app/tasks/${task}/restore`);
        expect(await taskOwner(task)).toBe('-,pharmacist');
      } finally {
        await operatorQuery`
          UPDATE tenancy.memberships SET deleted_at = NULL, delete_reason = NULL
          WHERE id = ${member('pharmacist').membershipId}`;
      }
    });

    it('a rules run heals a task already stuck with someone who cannot see it, once', async () => {
      await owner.expect(200, 'a queue task', 'POST', '/app/tasks', {
        title: 'Stuck',
        due_at: due,
        owner_role: 'front_desk',
      });
      const task = owner.last('.data.id');
      await operatorQuery`
        UPDATE app.tasks SET owner_membership_id = ${member('accountant').membershipId}, owner_role = NULL
        WHERE public_id = ${task}`;
      await runTaskRules();
      // Accountant sees no tasks and a hand-made task has no rule queue: Admin's.
      expect(await taskOwner(task)).toBe('-,admin');
      await runTaskRules();
      expect(await releases(task)).toEqual([`${member('accountant').membershipPublicId}>admin`]);
    });

    it('pausing a member sends their tasks to their role’s queue', async () => {
      const task = await taskFor('marketing');
      await editMember('marketing', { status: 'suspended' });
      expect(await taskOwner(task)).toBe('-,marketing');
    });

    it('a reassign racing the loss of the branch never leaves the task with them', async () => {
      const { vesu, adajan } = fixture.branches;
      const frontDesk = member('front_desk').membershipPublicId;
      for (let round = 0; round < 4; round += 1) {
        await editMember('front_desk', { branch_ids: [vesu, adajan] });
        await owner.expect(200, 'an Adajan queue task', 'POST', '/app/tasks', {
          title: `Race ${round}`,
          due_at: due,
          owner_role: 'admin',
          lead_id: adajanLead,
        });
        const task = owner.last('.data.id');
        const racer = new AppFlow(app, fixture).as('owner');
        const [reassigned, edited] = await Promise.all([
          racer.call('POST', `/app/tasks/${task}/reassign`, { owner_membership_id: frontDesk }),
          new AppFlow(app, fixture)
            .as('owner')
            .call('PATCH', `/tenancy/organization/memberships/${frontDesk}`, {
              branch_ids: [vesu],
            }),
        ]);
        expect(edited.status).toBe(200);
        expect([200, 400]).toContain(reassigned.status);
        expect((await taskOwner(task)).startsWith(frontDesk), `round ${round}`).toBe(false);
      }
    });

    it('two transactions: a task given to a member while the branch is taken waits, then moves', async () => {
      const therapist = member('therapist');
      const adajan = fixture.branches.adajan;
      await owner.expect(200, 'therapist at Adajan', 'PUT', `/app/branches/${adajan}/members`, {
        membership_ids: [therapist.membershipPublicId],
      });
      await owner.expect(200, 'an Adajan queue task', 'POST', '/app/tasks', {
        title: 'Given meanwhile',
        due_at: due,
        owner_role: 'admin',
        lead_id: adajanLead,
      });
      const task = owner.last('.data.id');
      let dropped: ReturnType<AppFlow['call']> | undefined;
      // The first transaction is a reassign that has checked the therapist and holds their row.
      await withOperatorTransaction(async (transaction) => {
        await transaction`SELECT id FROM tenancy.memberships WHERE id = ${therapist.membershipId} FOR SHARE`;
        await transaction`
          UPDATE app.tasks SET owner_membership_id = ${therapist.membershipId}, owner_role = NULL
          WHERE public_id = ${task}`;
        dropped = new AppFlow(app, fixture)
          .as('owner')
          .call('PUT', `/app/branches/${adajan}/members`, { membership_ids: [] });
        await waitForLockWait({
          tableName: 'memberships',
          failureMessage: 'the branch change did not wait for the task given meanwhile',
        });
      });
      expect((await dropped!).status).toBe(200);
      expect(await taskOwner(task)).toBe('-,therapist');
    });
  });

  describe('review of S1: writers at the same moment, queues, counts and notices', () => {
    /** Open tasks made behind the app's back for members, `count` each — their public ids. */
    async function tasksOwnedBy(membershipIds: readonly number[], count: number): Promise<void> {
      for (const membershipId of membershipIds) {
        for (let index = 0; index < count; index += 1) {
          await operatorQuery`
            INSERT INTO app.tasks (public_id, organization_id, kind, title, owner_membership_id, due_at)
            VALUES (${generatePublicId('task')}, ${fixture.organization.id}, 'manual', 'Stuck',
              ${membershipId}, now() + interval '1 day')`;
        }
      }
    }

    /** A role's internal id. */
    async function roleId(role: AppFixtureRole): Promise<number> {
      const [row] = await operatorQuery<{ id: number }[]>`
        SELECT id::int AS id FROM tenancy.roles WHERE public_id = ${fixture.roles[role]}`;
      return row?.id ?? 0;
    }

    it('a reassign holding a task and its new owner meets a team PUT dropping the old owner: no deadlock, nothing lost', async () => {
      const [therapist, frontDesk] = [member('therapist'), member('front_desk')];
      const adajan = fixture.branches.adajan;
      await owner.expect(200, 'both at Adajan', 'PUT', `/app/branches/${adajan}/members`, {
        membership_ids: [therapist.membershipPublicId, frontDesk.membershipPublicId],
      });
      const task = await taskFor('therapist', adajanLead);
      let dropped: AppFlowResponse | undefined;
      // The reassign to the front desk: the task first (the base action holds it) …
      await withOperatorTransaction(async (transaction) => {
        await transaction`SELECT id FROM app.tasks WHERE public_id = ${task} FOR UPDATE`;
        const put = new AppFlow(app, fixture)
          .as('owner')
          .call('PUT', `/app/branches/${adajan}/members`, {
            membership_ids: [frontDesk.membershipPublicId],
          });
        // … the team change takes its members and runs until it is done or waits on the task …
        await Promise.race([
          put,
          waitForLockWait({
            tableName: 'tasks',
            failureMessage: 'no wait',
            timeoutMilliseconds: 2_000,
          }).catch(() => undefined),
        ]);
        // … then the new owner FOR SHARE, as the owner check does, and the write.
        await transaction`SELECT id FROM tenancy.memberships WHERE id = ${frontDesk.membershipId} FOR SHARE`;
        await transaction`
          UPDATE app.tasks SET owner_membership_id = ${frontDesk.membershipId}, owner_role = NULL
          WHERE public_id = ${task}`;
        dropped = await put;
      });
      expect(dropped?.status, JSON.stringify(dropped?.body)).toBe(200);
      // The sweep left the task it could not lock to its writer, whose owner may have it.
      expect(await taskOwner(task)).toBe(`${frontDesk.membershipPublicId},-`);
    });

    it('two role edits at once hand each member’s tasks on once', async () => {
      await editMember('marketing', { status: 'active' });
      await editMember('counsellor', {
        role_ids: [fixture.roles.counsellor, fixture.roles.marketing],
      });
      const [counsellorTask, marketingTask] = [
        await taskFor('counsellor'),
        await taskFor('marketing'),
      ];
      const permissions = (role: AppFixtureRole) =>
        `/tenancy/organization/roles/${fixture.roles[role]}/permissions`;
      const roles = ['counsellor', 'marketing'] as const;
      const answers = await Promise.all(
        roles.map((role) =>
          new AppFlow(app, fixture).as('owner').call('PATCH', permissions(role), {
            remove_permission_codes: ['task:read'],
          }),
        ),
      );
      const states = [await taskOwner(counsellorTask), await taskOwner(marketingTask)];
      for (const role of roles) {
        await owner.expect(200, `${role} sees tasks again`, 'PATCH', permissions(role), {
          add_permission_codes: ['task:read'],
        });
      }
      await editMember('counsellor', { role_ids: [fixture.roles.counsellor] });
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      expect(states).toEqual(['-,admin', '-,admin']);
      expect(await releases(counsellorTask)).toHaveLength(1);
      expect(await releases(marketingTask)).toHaveLength(1);
    });

    it('a rule task whose queue role cannot see tasks goes to the member’s role, else Admin', async () => {
      const appointment = await visit(member('doctor').membershipId, fixture.branchIds.vesu);
      const feedback = generatePublicId('task');
      await operatorQuery`
        INSERT INTO app.tasks (public_id, organization_id, kind, rule_key, title,
          owner_membership_id, contact_id, appointment_id, branch_id, due_at)
        SELECT ${feedback}, a.organization_id, 'rule', 'feedback', 'Ask how the visit was',
          ${member('accountant').membershipId}, a.contact_id, a.id, a.branch_id, now()
        FROM app.appointments a WHERE a.public_id = ${appointment}`;
      const counsellorRole = await roleId('counsellor');
      await operatorQuery`
        DELETE FROM tenancy.role_permissions
        WHERE role_id = ${counsellorRole} AND permission_code = 'task:read'`;
      try {
        await runTaskRules();
      } finally {
        await operatorQuery`
          INSERT INTO tenancy.role_permissions (role_id, permission_code)
          VALUES (${counsellorRole}, 'task:read') ON CONFLICT DO NOTHING`;
      }
      // The feedback queue is the Counsellor's, who see no tasks; the accountant sees none: Admin.
      expect(await taskOwner(feedback)).toBe('-,admin');
    });

    it('a role save sweeps only when task:read or branch:read leaves the role', async () => {
      const task = await taskFor('pharmacist');
      await operatorQuery`
        UPDATE tenancy.memberships SET status = 'suspended'
        WHERE id = ${member('pharmacist').membershipId}`;
      const permissions = `/tenancy/organization/roles/${fixture.roles.pharmacist}/permissions`;
      try {
        await owner.expect(200, 'another code goes', 'PATCH', permissions, {
          remove_permission_codes: ['contact:read'],
        });
        // No task code left the role: the stuck task is left to the rules run.
        expect(await taskOwner(task)).toBe(`${member('pharmacist').membershipPublicId},-`);
      } finally {
        await owner.expect(200, 'it comes back', 'PATCH', permissions, {
          add_permission_codes: ['contact:read'],
        });
        await operatorQuery`
          UPDATE tenancy.memberships SET status = 'active'
          WHERE id = ${member('pharmacist').membershipId}`;
      }
    });

    it('one sweep’s queries do not grow with the tasks it moves; a second sweep writes nothing', async () => {
      const roles = ['pharmacist', 'marketing', 'therapist'] as const;
      const ids = roles.map((role) => member(role).membershipId);
      const previousMainRoleIds = new Map<number, number>();
      for (const role of roles)
        previousMainRoleIds.set(member(role).membershipId, await roleId(role));
      /** Pauses the members behind the app's back, sweeps them, and counts the sweep's queries. */
      const sweep = async (): Promise<number> => {
        await operatorQuery`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ANY(${ids})`;
        try {
          return await runOrganizationScopedWorkerJob({
            job: { organizationPublicId: fixture.organization.publicId },
            processor: async () => {
              const spy = vi.spyOn(pg.Client.prototype, 'query');
              try {
                await releaseLostTaskAccess({
                  organizationId: fixture.organization.id,
                  change: { membershipIds: ids },
                  previousMainRoleIds,
                });
                // The sweep's own connection only: other work of the process may query meanwhile.
                const perClient = new Map<unknown, number>();
                for (const client of spy.mock.contexts) {
                  perClient.set(client, (perClient.get(client) ?? 0) + 1);
                }
                return Math.max(0, ...perClient.values());
              } finally {
                spy.mockRestore();
              }
            },
          });
        } finally {
          await operatorQuery`UPDATE tenancy.memberships SET status = 'active' WHERE id = ANY(${ids})`;
        }
      };
      // First whatever earlier tests left with them, so both counted sweeps move only their own.
      await sweep();
      await tasksOwnedBy(ids, 1);
      const few = await sweep();
      await tasksOwnedBy(ids, 5);
      const many = await sweep();
      expect(many, `1 task each: ${few} queries; 5 each: ${many}`).toBe(few);
      const [written] = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.task_owner_changes WHERE from_membership_id = ANY(${ids})`;
      await sweep();
      const [again] = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM app.task_owner_changes WHERE from_membership_id = ANY(${ids})`;
      expect(again?.count, 'a second sweep writes nothing new').toBe(written?.count);
    });

    it('a rules run waits for a member being paused, then opens their lead’s follow-up for the queue', async () => {
      const counsellor = member('counsellor');
      await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
        first_name: 'Follow',
        phones: [{ phone: '+919812300404', is_primary: true }],
      });
      await owner.expect(200, 'a lead', 'POST', '/app/leads', {
        contact_id: owner.last('.data.id'),
        branch_id: fixture.branches.vesu,
        source: 'walk_in',
      });
      const lead = owner.last('.data.id');
      await operatorQuery`
        UPDATE app.leads SET owner_membership_id = ${counsellor.membershipId}, status = 'follow_up',
          follow_up_at = now() - interval '1 hour'
        WHERE public_id = ${lead}`;
      let run: Promise<void> | undefined;
      try {
        await withOperatorTransaction(async (transaction) => {
          await transaction`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${counsellor.membershipId}`;
          run = runTaskRules();
          await waitForLockWait({
            tableName: 'memberships',
            failureMessage: 'the rules run did not wait for the member being paused',
          });
        });
        await run;
        const [followUp] = await operatorQuery<{ state: string }[]>`
          SELECT coalesce(t.owner_membership_id::text, '-') || ',' || coalesce(t.owner_role, '-') AS state
          FROM app.tasks t WHERE t.rule_key = 'follow_up'
            AND t.lead_id = (SELECT id FROM app.leads WHERE public_id = ${lead})`;
        expect(followUp?.state).toBe('-,counsellor');
      } finally {
        await run?.catch(() => undefined);
        await operatorQuery`UPDATE tenancy.memberships SET status = 'active' WHERE id = ${counsellor.membershipId}`;
      }
    });

    it('a visit moved to a branch its task’s owner reads still leaves an owner who sees no tasks', async () => {
      const { vesu, adajan } = fixture.branches;
      await editMember('doctor', { branch_ids: [vesu, adajan] });
      await editMember('therapist', { branch_ids: [vesu, adajan] });
      const appointment = generatePublicId('appointment');
      await operatorQuery`
        INSERT INTO app.appointments (public_id, organization_id, contact_id, branch_id,
          doctor_membership_id, appointment_date, start_time, duration_minutes, service_label, status)
        SELECT ${appointment}, c.organization_id, c.id, ${fixture.branchIds.vesu},
          ${member('doctor').membershipId}, ${calendarDay(fixture, 6)}::date, '11:00'::time, 30,
          'Consultation', 'scheduled'
        FROM app.contacts c WHERE c.public_id = ${contact}`;
      await owner.expect(200, 'a task for the therapist', 'POST', '/app/tasks', {
        title: 'Before the visit',
        due_at: due,
        owner_membership_id: member('therapist').membershipPublicId,
        appointment_id: appointment,
      });
      const task = owner.last('.data.id');
      const therapistRole = await roleId('therapist');
      // The therapist's role loses task:read behind the app's back: nothing swept yet.
      await operatorQuery`
        UPDATE tenancy.memberships SET role_id = ${await roleId('accountant')}
        WHERE id = ${member('therapist').membershipId}`;
      try {
        await owner.expect(200, 'the move', 'PATCH', `/app/appointments/${appointment}`, {
          branch_id: adajan,
        });
        expect(await taskOwner(task)).toBe('-,admin');
      } finally {
        await operatorQuery`
          UPDATE tenancy.memberships SET role_id = ${therapistRole}
          WHERE id = ${member('therapist').membershipId}`;
      }
    });

    it('the rules run tells the owner once about the tasks it heals', async () => {
      await owner.expect(200, 'a queue task', 'POST', '/app/tasks', {
        title: 'Stuck again',
        due_at: due,
        owner_role: 'front_desk',
      });
      const task = owner.last('.data.id');
      await operatorQuery`
        UPDATE app.tasks SET owner_membership_id = ${member('accountant').membershipId}, owner_role = NULL
        WHERE public_id = ${task}`;
      const notices = await releaseNotices();
      await runTaskRules();
      expect(await taskOwner(task)).toBe('-,admin');
      expect(await releaseNotices()).toBe(notices + 1);
      await runTaskRules();
      expect(await releaseNotices(), 'nothing new: no second notice').toBe(notices + 1);
    });

    it('the seat check after a downgrade pauses the newest member and hands on their tasks, telling the owner', async () => {
      const pharmacist = member('pharmacist');
      await operatorQuery`
        UPDATE tenancy.memberships SET joined_at = now() WHERE id = ${pharmacist.membershipId}`;
      const task = await taskFor('pharmacist');
      const [seats] = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM tenancy.memberships
        WHERE organization_id = ${fixture.organization.id} AND deleted_at IS NULL
          AND status IN ('active', 'invited')`;
      const notices = await releaseNotices();
      try {
        const suspended =
          await app.tenancyDomain.membershipService.suspendExcessActiveMembersToFitCeiling({
            organizationPublicId: fixture.organization.publicId,
            ceiling: (seats?.count ?? 0) - 1,
          });
        expect(suspended).toBe(1);
        expect(await taskOwner(task)).toBe('-,pharmacist');
        expect(await releases(task)).toEqual([`${pharmacist.membershipPublicId}>pharmacist`]);
        expect(await releaseNotices()).toBe(notices + 1);
      } finally {
        await operatorQuery`
          UPDATE tenancy.memberships SET status = 'active' WHERE id = ${pharmacist.membershipId}`;
      }
    });

    it('the seat check judges its candidates under the lock: one paused meanwhile is not picked', async () => {
      const [pharmacist, marketing] = [member('pharmacist'), member('marketing')];
      await operatorQuery`
        UPDATE tenancy.memberships SET status = 'active', joined_at = now() + interval '2 minutes'
        WHERE id = ${pharmacist.membershipId}`;
      await operatorQuery`
        UPDATE tenancy.memberships SET status = 'active', joined_at = now() + interval '1 minute'
        WHERE id = ${marketing.membershipId}`;
      const [seats] = await operatorQuery<{ count: number }[]>`
        SELECT count(*)::int AS count FROM tenancy.memberships
        WHERE organization_id = ${fixture.organization.id} AND deleted_at IS NULL
          AND status IN ('active', 'invited')`;
      let suspended: Promise<number> | undefined;
      try {
        // Someone pauses the newest member while the seat check runs.
        await withOperatorTransaction(async (transaction) => {
          await transaction`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${pharmacist.membershipId}`;
          suspended = app.tenancyDomain.membershipService.suspendExcessActiveMembersToFitCeiling({
            organizationPublicId: fixture.organization.publicId,
            ceiling: (seats?.count ?? 0) - 1,
          });
          await waitForLockWait({
            tableName: 'memberships',
            failureMessage: 'the seat check did not wait for the member being paused',
          });
        });
        expect(await suspended).toBe(1);
        const [state] = await operatorQuery<{ status: string }[]>`
          SELECT status FROM tenancy.memberships WHERE id = ${marketing.membershipId}`;
        // The seat it needed is the next newest member's, not the one already paused.
        expect(state?.status).toBe('suspended');
      } finally {
        await suspended?.catch(() => undefined);
        await operatorQuery`
          UPDATE tenancy.memberships SET status = 'active'
          WHERE id IN (${pharmacist.membershipId}, ${marketing.membershipId})`;
      }
    });

    it('an ownership transfer hands on the former owner’s tasks their new role cannot open', async () => {
      const task = await taskFor('owner');
      const admin = member('admin');
      const stepUpFlow = async (role: AppFixtureRole) =>
        new AppFlow(app, fixture).withToken(
          await generateTestToken({
            userId: member(role).userPublicId,
            organizationPublicId: fixture.organization.publicId,
            stepUp: true,
          }),
        );
      const notices = await releaseNotices('admin');
      await (await stepUpFlow('owner')).expect(
        200,
        'the owner hands the clinic to the admin and becomes an accountant',
        'POST',
        '/tenancy/organization/transfer-ownership',
        { new_owner_user_id: admin.userPublicId, former_owner_role_id: fixture.roles.accountant },
      );
      try {
        expect(await taskOwner(task)).toBe('-,owner');
        expect(await releases(task)).toEqual([`${member('owner').membershipPublicId}>owner`]);
        // The new owner is the one told.
        expect(await releaseNotices('admin')).toBe(notices + 1);
      } finally {
        await (await stepUpFlow('admin')).expect(
          200,
          'and back',
          'POST',
          '/tenancy/organization/transfer-ownership',
          {
            new_owner_user_id: member('owner').userPublicId,
            former_owner_role_id: fixture.roles.admin,
          },
        );
      }
    });
  });
});
