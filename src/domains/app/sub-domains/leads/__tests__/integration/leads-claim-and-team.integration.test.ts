import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import {
  operatorQuery,
  waitForLockWait,
  withOperatorTransaction,
} from '@/tests/helpers/operator-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { createMembership } from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  AppFlow,
  type AppFlowResponse,
  calendarDay,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Iteration 21 (`fix-leads-tasks-and-search-2027-01-01-fjry`), the server side of bugs 168, 175,
 * 123 and 167: "Claim it" on a task is the lead's own claim (LT17, LT18), a refusal carries
 * `details` and readable words (LT19, LT20), one team member is added or removed at a time (LT5 –
 * LT7), and an undo of a Booked lead reopens it into Booked again, or into a dated Follow-up
 * (LT21).
 */
describe('Leads — the claim, refusal details and the team one at a time (iteration 21)', () => {
  const S = String(Date.now());
  const lastName = `t${S}`;
  const digits = `6${S.slice(-7)}`;
  const REASON = '.error.reason';
  const FIELDS = '[.error.errors[].field] | join(",")';
  const ISO_INSTANT = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;
  const INNER_ID = /\b(lead|mem|con)_[a-z0-9]{21}\b/;
  const TEAM = '[.data.involved_membership_ids[]] | sort | join(",")';
  const NOWHERE_MEMBERSHIP = 'mem_aaaaaaaaaaaaaaaaaaaaa';

  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let admin = '';
  let counsellor = '';
  let frontDesk = '';
  let people = 0;
  /** Members this suite adds to the fixture's, so a lead can reach its ten involved and more. */
  const extraMembers: { publicId: string }[] = [];

  /** A flow of its own for a fixture member, so two people can call at once. */
  function flowOf(role: AppFixtureRole): AppFlow {
    return new AppFlow(app, fixture).as(role);
  }

  /** A new contact of this run. */
  async function person(firstName: string): Promise<string> {
    people += 1;
    flow.as('owner');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: lastName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    return flow.last('.data.id');
  }

  /** A lead for a new person in Vesu, with `fields`; answers its id. */
  async function leadFor(firstName: string, fields: Record<string, unknown> = {}): Promise<string> {
    const contact = await person(firstName);
    flow.as('owner');
    await flow.expect(200, `${firstName}'s lead`, 'POST', '/app/leads', {
      contact_id: contact,
      branch_id: vesu,
      ...fields,
    });
    return flow.last('.data.id');
  }

  /** The hold of a lead runs out now. */
  async function endHold(lead: string): Promise<void> {
    await operatorQuery`
      UPDATE app.leads SET held_until = now() - interval '1 minute' WHERE public_id = ${lead}
    `;
  }

  /** One run of the task rules for the fixture organization. */
  async function runTaskRules(): Promise<void> {
    const organizationPublicId = fixture.organization.publicId;
    await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
  }

  /** The open tasks of a rule for a lead, after a rules run; answers the first one's id. */
  async function ruleTaskOf(rule: string, lead: string): Promise<string> {
    await runTaskRules();
    flow.as('owner');
    await flow.expect(
      200,
      `the ${rule} task`,
      'GET',
      `/app/tasks?scope=everyone&tab=open&rule_key=${rule}&lead_id=${lead}`,
    );
    return flow.last('.data[0].id // ""');
  }

  /** The display name of a membership. */
  async function displayNameOf(membershipPublicId: string): Promise<string> {
    const rows = await operatorQuery<{ display_name: string }[]>`
      SELECT display_name FROM tenancy.memberships WHERE public_id = ${membershipPublicId}
    `;
    return rows[0]?.display_name ?? '';
  }

  /** The statuses of answers that ran at once, sorted. */
  const statusesOf = (responses: AppFlowResponse[]) =>
    responses
      .map((response) => response.status)
      .sort()
      .join(',');

  /** The `reason` of the refused one of answers that ran at once. */
  const refusedReason = (responses: AppFlowResponse[]) =>
    (responses.find((response) => response.status === 409)?.body as { error: { reason: string } })
      ?.error.reason;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;
    admin = fixture.members.admin.membershipPublicId;
    counsellor = fixture.members.counsellor.membershipPublicId;
    frontDesk = fixture.members.front_desk.membershipPublicId;
    const [frontDeskRole] = await operatorQuery<{ id: string }[]>`
      SELECT id FROM tenancy.roles WHERE public_id = ${fixture.roles.front_desk}
    `;
    for (const name of ['Asha', 'Bela', 'Chitra', 'Dipti', 'Ekta', 'Fiza']) {
      const user = await createTestUser({
        email: `extra-${name.toLowerCase()}.${S}@fixture.example`,
        firstName: name,
        lastName: 'Member',
        isEmailVerified: true,
      });
      const membership = await createMembership({
        userId: user.id,
        organizationId: fixture.organization.id,
        roleId: Number(frontDeskRole!.id),
      });
      await grantTestBranchMember({
        branchId: fixture.branchIds.vesu,
        membershipId: membership.id,
        organizationId: fixture.organization.id,
      });
      extraMembers.push({ publicId: membership.public_id });
    }
  });

  afterAll(async () => {
    await app.close();
  });

  describe('bug 168 — "Claim it" on a task is the lead claim', () => {
    it('a lead a colleague claimed meanwhile is refused from its task with lead_held, and the task stays open', async () => {
      const lead = await leadFor('Dev', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      expect(task).toMatch(/^task_/);

      flow.as('admin');
      await flow.expect(200, 'the admin claims on Leads', 'POST', `/app/leads/${lead}/claim`);
      flow.as('counsellor');
      await flow.expect(409, 'Claim it, late', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
      });
      flow.expectValue('refused: held', REASON, 'lead_held');
      flow.expectValue('details: the lead', '.error.details.lead_id', lead);
      flow.expectValue('details: the holder', '.error.details.owner_membership_id', admin);
      flow.expectValue(
        'details: the name',
        '.error.details.owner_name',
        await displayNameOf(admin),
      );
      flow.expectValue('details: until', '.error.details.held_until | test("Z$")', true);
      expect(flow.last('.error.detail')).not.toMatch(ISO_INSTANT);

      flow.as('owner');
      await flow.expect(200, 'the task', 'GET', `/app/tasks/${task}`);
      flow.expectValue('the task stays open', '.data.status', 'open');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue("still the admin's", '.data.owner_membership_id', admin);
    });

    it('a free lead is claimed from its task: the old owner stays on the team, the new owner is not also involved', async () => {
      const lead = await leadFor('Esha', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      flow.as('counsellor');
      await flow.expect(200, 'Claim it', 'POST', `/app/tasks/${task}/resolve`, { outcome: 'done' });
      flow.expectValue('the task is done', '.data.status', 'done');
      flow.as('owner');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('the counsellor owns it', '.data.owner_membership_id', counsellor);
      flow.expectValue('held', '.data.held_until != null', true);
      flow.expectValue('the front desk stays involved, the counsellor is not', TEAM, frontDesk);
    });

    it('a lead closed meanwhile cannot be claimed from its task (lead_closed), nor its task reassigned', async () => {
      const lead = await leadFor('Farah', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      flow.as('owner');
      await flow.expect(200, 'the lead is lost', 'PATCH', `/app/leads/${lead}`, { status: 'lost' });
      flow.as('counsellor');
      await flow.expect(409, 'Claim it on a lost lead', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
      });
      flow.expectValue('refused: closed', REASON, 'lead_closed');
      flow.as('owner');
      await flow.expect(
        409,
        'reassign the task of a lost lead',
        'POST',
        `/app/tasks/${task}/reassign`,
        { owner_membership_id: counsellor },
      );
      flow.expectValue('reassign refused: closed', REASON, 'lead_closed');
      await flow.expect(200, 'the task', 'GET', `/app/tasks/${task}`);
      flow.expectValue('the task stays open', '.data.status', 'open');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('the owner unchanged', '.data.owner_membership_id', frontDesk);
    });

    it('two claims at once — the Leads page and the task — only one wins, the other is lead_held', async () => {
      const lead = await leadFor('Gita', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      const answers = await Promise.all([
        flowOf('admin').call('POST', `/app/leads/${lead}/claim`),
        flowOf('counsellor').call('POST', `/app/tasks/${task}/resolve`, { outcome: 'done' }),
      ]);
      expect(statusesOf(answers)).toBe('200,409');
      expect(refusedReason(answers)).toBe('lead_held');
    });

    it('the Leads page claims between the task claim reading the lead and locking it: lead_held with details, never record_changed', async () => {
      const lead = await leadFor('Gauri', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      const claimer = fixture.members.counsellor;
      let fromTask: Promise<AppFlowResponse> | undefined;
      // Holds the counsellor's row, so "Claim it" has read the lead's owner (the front desk) and
      // waits before it locks the lead; meanwhile the admin's claim on the Leads page commits.
      await withOperatorTransaction(async (memberHolder) => {
        await memberHolder`
          SELECT id FROM tenancy.memberships WHERE id = ${claimer.membershipId} FOR NO KEY UPDATE`;
        fromTask = flowOf('counsellor').call('POST', `/app/tasks/${task}/resolve`, {
          outcome: 'done',
        });
        await waitForLockWait({
          tableName: 'memberships',
          failureMessage: '"Claim it" never waited for the counsellor',
        });
        // The colleague's claim lands and commits: the admin owns and holds the lead now.
        await operatorQuery`
          UPDATE app.leads SET owner_membership_id = ${fixture.members.admin.membershipId},
            held_until = now() + interval '3 days' WHERE public_id = ${lead}`;
      });
      const answer = await fromTask;
      const body = JSON.stringify(answer?.body);
      expect(answer?.status, body).toBe(409);
      const error = (answer?.body as { error?: Record<string, unknown> } | undefined)?.error ?? {};
      expect(error.reason, body).toBe('lead_held');
      expect(error.details, body).toMatchObject({
        lead_id: lead,
        owner_membership_id: admin,
        owner_name: await displayNameOf(admin),
      });
      expect(String(error.detail), body).toContain(await displayNameOf(admin));
      // The refusal leaves the task open and the lead with the admin.
      flow.as('owner');
      await flow.expect(200, 'the task', 'GET', `/app/tasks/${task}`);
      flow.expectValue('the task stays open', '.data.status', 'open');
    });

    /**
     * "Claim it" while a colleague's change lands between the task's reads and its locks: the
     * member's row is held, so the claim has read the lead's owner and waits; `change` then commits.
     */
    async function claimItRacing(options: {
      role: AppFixtureRole;
      task: string;
      change: () => Promise<unknown>;
    }): Promise<AppFlowResponse | undefined> {
      let fromTask: Promise<AppFlowResponse> | undefined;
      await withOperatorTransaction(async (memberHolder) => {
        await memberHolder`
          SELECT id FROM tenancy.memberships
          WHERE id = ${fixture.members[options.role].membershipId} FOR NO KEY UPDATE`;
        fromTask = flowOf(options.role).call('POST', `/app/tasks/${options.task}/resolve`, {
          outcome: 'done',
        });
        await waitForLockWait({
          tableName: 'memberships',
          failureMessage: `"Claim it" never waited for the ${options.role}`,
        });
        await options.change();
      });
      return fromTask;
    }

    it('a lead moved meanwhile to a branch the caller cannot see and claimed there: no holder, no details — the 404 the Leads page gives', async () => {
      const lead = await leadFor('Garima', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      // The admin (who reads every branch) moves the lead to Adajan and holds it there.
      const answer = await claimItRacing({
        role: 'counsellor',
        task,
        change: () => operatorQuery`
          UPDATE app.leads SET branch_id = ${fixture.branchIds.adajan},
            owner_membership_id = ${fixture.members.admin.membershipId},
            held_until = now() + interval '3 days' WHERE public_id = ${lead}`,
      });
      const body = JSON.stringify(answer?.body);
      const name = await displayNameOf(admin);
      expect(body).not.toContain(name);
      expect(body).not.toContain(admin);
      const error = (answer?.body as { error?: Record<string, unknown> } | undefined)?.error ?? {};
      expect(error.details, body).toBeUndefined();
      expect(error.reason, body).not.toBe('lead_held');
      flow.as('counsellor');
      const fromLeads = await flow.call('POST', `/app/leads/${lead}/claim`);
      expect(answer?.status, body).toBe(fromLeads.status);
      expect(fromLeads.status).toBe(404);
      flow.as('owner');
      await flow.expect(200, 'the task', 'GET', `/app/tasks/${task}`);
      flow.expectValue('the task stays open', '.data.status', 'open');
    });

    it('a caller without lead:update whose "Claim it" a colleague beat: 403 missing_permission, never lead_held', async () => {
      const lead = await leadFor('Gulab', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      const answer = await claimItRacing({
        role: 'therapist',
        task,
        change: () => operatorQuery`
          UPDATE app.leads SET owner_membership_id = ${fixture.members.admin.membershipId},
            held_until = now() + interval '3 days' WHERE public_id = ${lead}`,
      });
      const body = JSON.stringify(answer?.body);
      expect(answer?.status, body).toBe(403);
      const error = (answer?.body as { error?: Record<string, unknown> } | undefined)?.error ?? {};
      expect(error.reason, body).toBe('missing_permission');
      expect(body).not.toContain(await displayNameOf(admin));
    });

    it('two Leads-page claims at once — one 200, one 409 lead_held', async () => {
      const lead = await leadFor('Hema');
      const answers = await Promise.all([
        flowOf('admin').call('POST', `/app/leads/${lead}/claim`),
        flowOf('counsellor').call('POST', `/app/leads/${lead}/claim`),
      ]);
      expect(statusesOf(answers)).toBe('200,409');
      expect(refusedReason(answers)).toBe('lead_held');
    });

    it('a role without lead:update cannot claim from a task', async () => {
      const lead = await leadFor('Isha', { owner_membership_id: frontDesk });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      flow.as('therapist');
      await flow.expect(403, 'the therapist: Claim it', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
      });
      flow.expectValue('why', REASON, 'missing_permission');
    });
  });

  describe('bug 175 — a refusal carries details and readable words', () => {
    it('lead_held names the holder, no ISO time, no inner id — in every language', async () => {
      const lead = await leadFor('Jaya', { owner_membership_id: admin });
      const name = await displayNameOf(admin);
      for (const language of ['en', 'es']) {
        flow.as('counsellor');
        await flow.expect(
          409,
          `claim a held lead (${language})`,
          'POST',
          `/app/leads/${lead}/claim`,
          undefined,
          { language },
        );
        flow.expectValue('reason', REASON, 'lead_held');
        const detail = flow.last('.error.detail');
        expect(detail, language).not.toMatch(ISO_INSTANT);
        expect(detail, language).not.toMatch(INNER_ID);
        expect(detail, language).toContain(name);
        flow.expectValue('details: holder', '.error.details.owner_membership_id', admin);
        flow.expectValue('details: lead', '.error.details.lead_id', lead);
      }
    });

    it('lead_open_exists names the open lead by its number only; details carry its id and number', async () => {
      const contact = await person('Kavya');
      flow.as('owner');
      await flow.expect(200, 'a closed lead', 'POST', '/app/leads', {
        contact_id: contact,
        status: 'lost',
      });
      const closed = flow.last('.data.id');
      await flow.expect(200, 'an open one', 'POST', '/app/leads', { contact_id: contact });
      const open = flow.last('.data.id');
      const openNumber = flow.last('.data.lead_number');
      for (const language of ['en', 'es']) {
        await flow.expect(
          409,
          `reopen the old one (${language})`,
          'PATCH',
          `/app/leads/${closed}`,
          { status: 'follow_up' },
          { language },
        );
        flow.expectValue('reason', REASON, 'lead_open_exists');
        const detail = flow.last('.error.detail');
        expect(detail, language).not.toMatch(INNER_ID);
        expect(detail, language).toContain(`#${openNumber}`);
        flow.expectValue('details: id', '.error.details.lead_id', open);
        flow.expectValue('details: number', '.error.details.lead_number', openNumber);
      }
    });

    it('other errors keep their shape, with no details', async () => {
      flow.as('owner');
      await flow.expect(404, 'an unknown lead', 'GET', '/app/leads/lead_aaaaaaaaaaaaaaaaaaaaa');
      flow.expectValue('no details', '.error | has("details")', false);
    });
  });

  describe('bug 123 — one team member at a time', () => {
    it('adds and removes one person without dropping anyone, and retries are no-ops', async () => {
      const lead = await leadFor('Lata', { owner_membership_id: admin });
      const doctor = fixture.members.doctor.membershipPublicId;
      const members = `/app/leads/${lead}/involved-members`;
      flow.as('front_desk');
      await flow.expect(200, 'add the doctor', 'POST', members, { membership_id: doctor });
      flow.expectValue('the doctor is on the team', TEAM, doctor);
      await flow.expect(200, 'add the doctor again (a retry)', 'POST', members, {
        membership_id: doctor,
      });
      flow.expectValue('still once', TEAM, doctor);
      await flow.expect(
        422,
        'add without X-Idempotency-Key',
        'POST',
        members,
        { membership_id: doctor },
        { idempotencyKey: false },
      );
      await flow.expect(400, 'add the owner', 'POST', members, { membership_id: admin });
      flow.expectValue('owner: field', FIELDS, 'membership_id');
      await flow.expect(400, 'add an unknown member', 'POST', members, {
        membership_id: NOWHERE_MEMBERSHIP,
      });
      flow.expectValue('unknown: field', FIELDS, 'membership_id');
      await flow.expect(400, 'add with no member', 'POST', members, {});

      const answers = await Promise.all([
        flowOf('counsellor').call('POST', members, { membership_id: counsellor }),
        flowOf('front_desk').call('POST', members, { membership_id: frontDesk }),
      ]);
      expect(statusesOf(answers)).toBe('200,200');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue(
        'both adds at once stay',
        TEAM,
        [doctor, counsellor, frontDesk].sort().join(','),
      );

      await flow.expect(204, 'remove the doctor', 'DELETE', `${members}/${doctor}`);
      await flow.expect(204, 'remove the doctor again (a retry)', 'DELETE', `${members}/${doctor}`);
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('only the doctor went', TEAM, [counsellor, frontDesk].sort().join(','));
      await flow.expect(
        400,
        'remove an unknown member',
        'DELETE',
        `${members}/${NOWHERE_MEMBERSHIP}`,
      );

      await flow.expect(200, 'the whole-list route still works', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: [doctor],
      });
      flow.expectValue('the set replaced', TEAM, doctor);
    });

    it('at most ten: the eleventh of two adds at once is a 409 lead_involved_full', async () => {
      const lead = await leadFor('Mala');
      // Members who may join a lead's team: lead:read and Vesu (the one team-member rule).
      const roles = ['admin', 'doctor', 'front_desk', 'counsellor', 'marketing'] as const;
      const nine = [
        ...roles.map((role) => fixture.members[role].membershipPublicId),
        ...extraMembers.slice(0, 4).map((member) => member.publicId),
      ];
      flow.as('owner');
      await flow.expect(200, 'nine on the team', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: nine,
      });
      const members = `/app/leads/${lead}/involved-members`;
      const answers = await Promise.all([
        flowOf('owner').call('POST', members, { membership_id: extraMembers[4]!.publicId }),
        flowOf('admin').call('POST', members, { membership_id: extraMembers[5]!.publicId }),
      ]);
      expect(statusesOf(answers)).toBe('200,409');
      expect(refusedReason(answers)).toBe('lead_involved_full');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('ten on the team', '.data.involved_membership_ids | length', 10);
      await flow.expect(200, 'adding one already there, when full, is a no-op', 'POST', members, {
        membership_id: nine[0],
      });
    });

    it('gates: no lead:update is 403; a lead in another branch is 404', async () => {
      const lead = await leadFor('Nita');
      flow.as('accountant');
      await flow.expect(403, 'the accountant adds', 'POST', `/app/leads/${lead}/involved-members`, {
        membership_id: counsellor,
      });
      await flow.expect(
        403,
        'the accountant removes',
        'DELETE',
        `/app/leads/${lead}/involved-members/${counsellor}`,
      );
      const contact = await person('Ojas');
      flow.as('owner');
      await flow.expect(200, 'a lead in Adajan', 'POST', '/app/leads', {
        contact_id: contact,
        branch_id: adajan,
      });
      const adajanLead = flow.last('.data.id');
      flow.as('front_desk');
      await flow.expect(
        404,
        'front desk (Vesu) adds to an Adajan lead',
        'POST',
        `/app/leads/${adajanLead}/involved-members`,
        { membership_id: counsellor },
      );
      await flow.expect(
        404,
        'front desk (Vesu) removes from an Adajan lead',
        'DELETE',
        `/app/leads/${adajanLead}/involved-members/${counsellor}`,
      );
    });

    it('a colleague who joins by working the person bumps updated_at, so a stale whole-list save is refused', async () => {
      const lead = await leadFor('Pia', { owner_membership_id: admin, status: 'follow_up' });
      flow.as('owner');
      await flow.expect(200, 'read the lead', 'GET', `/app/leads/${lead}`);
      const read = flow.last('.data.updated_at');
      const contact = flow.last('.data.contact_id');
      flow.as('counsellor');
      await flow.expect(
        200,
        'the counsellor logs a call',
        'POST',
        `/app/contacts/${contact}/activities/log-call`,
        { direction: 'sent', body: 'Called about the offer' },
      );
      flow.as('owner');
      await flow.expect(200, 'the lead after the call', 'GET', `/app/leads/${lead}`);
      flow.expectValue('the counsellor joined', TEAM, counsellor);
      flow.expectValue('updated_at moved', `.data.updated_at > "${read}"`, true);
      await flow.expect(409, 'a whole-list save from the old read', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: [frontDesk],
        expected_updated_at: read,
      });
      flow.expectValue('stale', REASON, 'record_changed');
    });
  });

  describe('bug 167 — undo of a Booked lead reopens it into Booked, or a dated Follow-up', () => {
    let slot = 0;

    /** The first working date (Monday–Saturday) from today + `from`, in the fixture's time zone. */
    function workDay(from: number): string {
      const timeZone = fixture.organization.timezone;
      for (let offset = from; offset < from + 7; offset += 1) {
        const at = new Date(Date.now() + offset * 86_400_000);
        if (new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(at) !== 'Sun') {
          return new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
        }
      }
      return calendarDay(fixture, from);
    }

    /** A Booked lead: a new person with a lead (New, no follow-up date) and a visit to come. */
    async function bookedLead(firstName: string) {
      slot += 1;
      const lead = await leadFor(firstName);
      flow.as('owner');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      const contact = flow.last('.data.contact_id');
      await flow.expect(200, 'a booking', 'POST', '/app/appointments', {
        contact_id: contact,
        branch_id: vesu,
        doctor_membership_id: fixture.members.doctor.membershipPublicId,
        appointment_date: workDay(2),
        start_time: `${String(9 + slot).padStart(2, '0')}:00`,
        service_label: 'Consultation',
      });
      const visit = flow.last('.data.id');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('Booked', '.data.status', 'appointment_scheduled');
      return { lead, visit };
    }

    for (const closing of ['not_interested', 'invalid', 'lost']) {
      it(`Booked → ${closing} → undo (follow_up) gives Booked while the visit is booked`, async () => {
        const { lead } = await bookedLead(`Q${closing.replaceAll('_', '')}`);
        await flow.expect(200, closing, 'PATCH', `/app/leads/${lead}`, { status: closing });
        await flow.expect(200, 'undo', 'PATCH', `/app/leads/${lead}`, {
          status: 'follow_up',
          follow_up_at: null,
        });
        flow.expectValue('Booked again', '.data.status', 'appointment_scheduled');
        flow.expectValue('open again', '.data.closed_at', 'null');
      });
    }

    it('the visit cancelled meanwhile → undo with the old follow-up time gives Follow-up at that time', async () => {
      const { lead, visit } = await bookedLead('Rupa');
      await flow.expect(200, 'not interested', 'PATCH', `/app/leads/${lead}`, {
        status: 'not_interested',
      });
      await flow.expect(
        200,
        'the visit is cancelled',
        'POST',
        `/app/appointments/${visit}/cancel`,
        {
          cancel_reason: 'patient_asked',
        },
      );
      const followUpAt = '2030-01-02T10:00:00.000Z';
      await flow.expect(200, 'undo', 'PATCH', `/app/leads/${lead}`, {
        status: 'follow_up',
        follow_up_at: followUpAt,
      });
      flow.expectValue('Follow-up', '.data.status', 'follow_up');
      flow.expectValue('the follow-up time comes back', '.data.follow_up_at', followUpAt);
    });

    it('the visit cancelled meanwhile → undo with no follow-up date gets now, and the follow-up task opens', async () => {
      const { lead, visit } = await bookedLead('Sara');
      await flow.expect(200, 'not interested', 'PATCH', `/app/leads/${lead}`, {
        status: 'not_interested',
      });
      await flow.expect(
        200,
        'the visit is cancelled',
        'POST',
        `/app/appointments/${visit}/cancel`,
        {
          cancel_reason: 'patient_asked',
        },
      );
      const before = Date.now();
      await flow.expect(200, 'undo, no date', 'PATCH', `/app/leads/${lead}`, {
        status: 'follow_up',
        follow_up_at: null,
      });
      flow.expectValue('Follow-up', '.data.status', 'follow_up');
      const dated = Date.parse(flow.last('.data.follow_up_at'));
      expect(Number.isNaN(dated), 'a follow-up date').toBe(false);
      expect(Math.abs(dated - before), 'dated now').toBeLessThan(60_000);
      expect(await ruleTaskOf('follow_up', lead), 'the follow-up task opens').toMatch(/^task_/);
    });
  });
});
