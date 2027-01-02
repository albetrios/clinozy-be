import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { createTestUser } from '@/tests/factories/user.factory.js';
import { grantTestBranchMember } from '@/tests/factories/branches.factory.js';
import { createMembership } from '@/domains/tenancy/__tests__/factories/permission.factory.js';
import { runOrganizationScopedWorkerJob } from '@/infrastructure/queue/worker-runtime/worker-processor.util.js';
import { runTaskRulesJob } from '@/domains/app/sub-domains/tasks/workers/task-rules.processor.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import {
  AppFlow,
  type AppFlowResponse,
} from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Iteration 21, the S2b review of bugs 123 and 168: one team-member rule for the add-one route and
 * the whole-list `PATCH` (active, holds lead:read, works at the lead's branch or reads every
 * branch — members already on the list keep their place); the owner check comes first; the owner a
 * claim, a `PATCH`, a release or a leave replaces stays on the team only while it has room (at most
 * ten); and a claim from a task reads the lead with the caller's branches (a 404, never the holder).
 */
describe('Leads — the team rule, the cap on every owner change, the claim by branch (iteration 21 review)', () => {
  const S = String(Date.now());
  const lastName = `r${S}`;
  const digits = `7${S.slice(-7)}`;
  const REASON = '.error.reason';
  const FIELDS = '[.error.errors[].field] | join(",")';
  const MESSAGES = '[.error.errors[].message] | join(",")';
  const TEAM = '[.data.involved_membership_ids[]] | sort | join(",")';
  const TEAM_SIZE = '.data.involved_membership_ids | length';
  const MAX = 10;

  let app: FastifyInstance;
  let fixture: AppFixture;
  let otherFixture: AppFixture;
  let flow: AppFlow;
  let vesu = '';
  let adajan = '';
  let owner = '';
  let admin = '';
  let counsellor = '';
  let therapist = '';
  let people = 0;
  let frontDeskRoleId = 0;
  /** Front-desk members in Vesu that this suite adds, so a team can reach ten with lead:read. */
  const extras: string[] = [];

  /** A new front-desk member in Vesu: its membership public id and internal id. */
  async function newFrontDesk(name: string): Promise<{ publicId: string; id: number }> {
    const user = await createTestUser({
      email: `review-${name.toLowerCase()}.${S}@fixture.example`,
      firstName: name,
      lastName: 'Review',
      isEmailVerified: true,
    });
    const membership = await createMembership({
      userId: user.id,
      organizationId: fixture.organization.id,
      roleId: frontDeskRoleId,
    });
    await grantTestBranchMember({
      branchId: fixture.branchIds.vesu,
      membershipId: membership.id,
      organizationId: fixture.organization.id,
    });
    return { publicId: membership.public_id, id: membership.id };
  }

  /** A lead for a new person, in Vesu unless `fields` say otherwise; answers its id. */
  async function leadFor(firstName: string, fields: Record<string, unknown> = {}): Promise<string> {
    people += 1;
    flow.as('owner');
    await flow.expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: lastName,
      phones: [{ phone: `+91${digits}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    await flow.expect(200, `${firstName}'s lead`, 'POST', '/app/leads', {
      contact_id: flow.last('.data.id'),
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

  /** A team of `size` members with lead:read in Vesu — never the admin (the owners below). */
  function teamOf(size: number): string[] {
    const members = ['doctor', 'front_desk', 'counsellor', 'marketing'] as const;
    return [...members.map((role) => fixture.members[role].membershipPublicId), ...extras].slice(
      0,
      size,
    );
  }

  /** A lead the admin owns, hold run out, with `size` on its team. */
  async function adminLeadWithTeam(firstName: string, size: number): Promise<string> {
    const lead = await leadFor(firstName, { owner_membership_id: admin });
    flow.as('owner');
    await flow.expect(200, `${size} on the team`, 'PATCH', `/app/leads/${lead}`, {
      involved_membership_ids: teamOf(size),
    });
    await endHold(lead);
    return lead;
  }

  /** A lead's team, read by the owner. */
  async function teamSize(lead: string): Promise<number> {
    flow.as('owner');
    await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
    return Number(flow.last(TEAM_SIZE));
  }

  /** A lead's team as stored — a member who left included (the response lists live members). */
  async function storedTeamSize(lead: string): Promise<number> {
    const [row] = await operatorQuery<{ size: number }[]>`
      SELECT count(*)::int AS size FROM app.lead_involved_memberships i
      JOIN app.leads l ON l.id = i.lead_id WHERE l.public_id = ${lead}`;
    return Number(row?.size ?? 0);
  }

  /** The first open task of a rule for a lead, after a rules run. */
  async function ruleTaskOf(rule: string, lead: string): Promise<string> {
    const organizationPublicId = fixture.organization.publicId;
    await runOrganizationScopedWorkerJob({
      job: { organizationPublicId },
      processor: (databaseHandle) => runTaskRulesJob({ databaseHandle, organizationPublicId }),
    });
    flow.as('owner');
    await flow.expect(
      200,
      `the ${rule} task`,
      'GET',
      `/app/tasks?scope=everyone&tab=open&rule_key=${rule}&lead_id=${lead}`,
    );
    return flow.last('.data[0].id // ""');
  }

  const noServerError = (answers: AppFlowResponse[]) => {
    for (const answer of answers) {
      expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(500);
    }
  };

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    otherFixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
    vesu = fixture.branches.vesu;
    adajan = fixture.branches.adajan;
    owner = fixture.members.owner.membershipPublicId;
    admin = fixture.members.admin.membershipPublicId;
    counsellor = fixture.members.counsellor.membershipPublicId;
    therapist = fixture.members.therapist.membershipPublicId;
    const [frontDeskRole] = await operatorQuery<{ id: string }[]>`
      SELECT id FROM tenancy.roles WHERE public_id = ${fixture.roles.front_desk}
    `;
    frontDeskRoleId = Number(frontDeskRole!.id);
    for (const name of ['Amla', 'Bina', 'Chandni', 'Diya', 'Ela', 'Falak', 'Gauri']) {
      extras.push((await newFrontDesk(name)).publicId);
    }
  });

  afterAll(async () => {
    await app.close();
  });

  describe('one team-member rule — add-one and the whole-list PATCH', () => {
    it('add-one refuses a member without lead:read, a paused one, a removed one and one without the branch', async () => {
      const lead = await leadFor('Hira');
      const members = `/app/leads/${lead}/involved-members`;
      flow.as('owner');
      await flow.expect(400, 'add the therapist (no lead:read)', 'POST', members, {
        membership_id: therapist,
      });
      flow.expectValue('therapist: field', FIELDS, 'membership_id');

      const paused = await newFrontDesk('Paused');
      await operatorQuery`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${paused.id}`;
      await flow.expect(400, 'add a paused member', 'POST', members, {
        membership_id: paused.publicId,
      });
      flow.expectValue('paused: field', FIELDS, 'membership_id');

      const removed = await newFrontDesk('Removed');
      await operatorQuery`UPDATE tenancy.memberships SET deleted_at = now() WHERE id = ${removed.id}`;
      await flow.expect(400, 'add a removed member', 'POST', members, {
        membership_id: removed.publicId,
      });
      flow.expectValue('removed: field', FIELDS, 'membership_id');

      const adajanLead = await leadFor('Indu', { branch_id: adajan });
      await flow.expect(
        400,
        'add a Vesu-only member to an Adajan lead',
        'POST',
        `/app/leads/${adajanLead}/involved-members`,
        { membership_id: counsellor },
      );
      flow.expectValue('no branch: field', FIELDS, 'membership_id');
      await flow.expect(
        200,
        'the admin (reads every branch) joins it',
        'POST',
        `/app/leads/${adajanLead}/involved-members`,
        {
          membership_id: admin,
        },
      );
      flow.expectValue('the admin is on', TEAM, admin);

      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('nobody was added', TEAM, '');
    });

    it('the whole-list PATCH refuses the same new members, and keeps one already on the list', async () => {
      const lead = await leadFor('Jhanvi');
      flow.as('owner');
      await flow.expect(400, 'PATCH a therapist in', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: [therapist],
      });
      flow.expectValue('therapist: field', FIELDS, 'involved_membership_ids');

      const paused = await newFrontDesk('Pausedlist');
      await operatorQuery`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${paused.id}`;
      await flow.expect(400, 'PATCH a paused member in', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: [paused.publicId],
      });
      flow.expectValue('paused: field', FIELDS, 'involved_membership_ids');

      const adajanLead = await leadFor('Kiran', { branch_id: adajan });
      await flow.expect(
        400,
        'PATCH a Vesu-only member onto an Adajan lead',
        'PATCH',
        `/app/leads/${adajanLead}`,
        { involved_membership_ids: [counsellor] },
      );
      flow.expectValue('no branch: field', FIELDS, 'involved_membership_ids');

      await flow.expect(400, 'a create with a therapist on the team', 'POST', '/app/leads', {
        contact_id: (
          await operatorQuery<{ public_id: string }[]>`
          SELECT c.public_id FROM app.contacts c JOIN app.leads l ON l.contact_id = c.id
          WHERE l.public_id = ${lead}`
        )[0]!.public_id,
        status: 'lost',
        involved_membership_ids: [therapist],
      });
      flow.expectValue('create: field', FIELDS, 'involved_membership_ids');

      // The therapist worked the person before the rule: they keep their place in a later save.
      await operatorQuery`
        INSERT INTO app.lead_involved_memberships (lead_id, membership_id, organization_id)
        SELECT l.id, m.id, l.organization_id FROM app.leads l, tenancy.memberships m
        WHERE l.public_id = ${lead} AND m.public_id = ${therapist}`;
      const doctor = fixture.members.doctor.membershipPublicId;
      await flow.expect(
        200,
        'PATCH keeps the therapist, adds the doctor',
        'PATCH',
        `/app/leads/${lead}`,
        {
          involved_membership_ids: [therapist, doctor],
        },
      );
      flow.expectValue('both on', TEAM, [therapist, doctor].sort().join(','));
      await flow.expect(
        200,
        'PATCH the valid members of the fixture',
        'PATCH',
        `/app/leads/${lead}`,
        {
          involved_membership_ids: teamOf(5),
        },
      );
      flow.expectValue('the set replaced', TEAM, teamOf(5).sort().join(','));
    });

    it('the owner is named as the owner, even when they could not be added anyway', async () => {
      const paused = await newFrontDesk('Pausedowner');
      const lead = await leadFor('Lalita', { owner_membership_id: paused.publicId });
      await operatorQuery`UPDATE tenancy.memberships SET status = 'suspended' WHERE id = ${paused.id}`;
      flow.as('owner');
      await flow.expect(
        400,
        'add the (paused) owner',
        'POST',
        `/app/leads/${lead}/involved-members`,
        {
          membership_id: paused.publicId,
        },
      );
      flow.expectValue('owner: field', FIELDS, 'membership_id');
      flow.expectValue('owner: the words', MESSAGES, 'The owner is not also involved');
    });
  });

  describe('at most ten — the replaced owner stays only while there is room', () => {
    it('L-c: a lead with ten involved, claimed by another member, ends with ten', async () => {
      const lead = await adminLeadWithTeam('Mehul', MAX);
      flow.as('owner');
      await flow.expect(200, 'the owner claims', 'POST', `/app/leads/${lead}/claim`);
      flow.expectValue('the owner owns it', '.data.owner_membership_id', owner);
      expect(await teamSize(lead)).toBe(MAX);
    });

    it('a claim from the task, with ten involved, ends with ten', async () => {
      const lead = await adminLeadWithTeam('Naina', MAX);
      const task = await ruleTaskOf('claim', lead);
      flow.as('owner');
      await flow.expect(200, 'Claim it', 'POST', `/app/tasks/${task}/resolve`, { outcome: 'done' });
      expect(await teamSize(lead)).toBe(MAX);
    });

    it('a PATCH of the owner, with ten involved, ends with ten', async () => {
      const lead = await adminLeadWithTeam('Ojasvi', MAX);
      flow.as('owner');
      await flow.expect(200, 'a new owner', 'PATCH', `/app/leads/${lead}`, {
        owner_membership_id: owner,
      });
      flow.expectValue('ten', TEAM_SIZE, MAX);
    });

    it('a release, with ten involved, ends with ten; with nine the owner stays', async () => {
      const full = await adminLeadWithTeam('Pari', MAX);
      flow.as('admin');
      await flow.expect(200, 'the admin releases', 'POST', `/app/leads/${full}/release`);
      expect(await teamSize(full)).toBe(MAX);

      const roomy = await adminLeadWithTeam('Qamar', MAX - 1);
      flow.as('admin');
      await flow.expect(200, 'the admin releases', 'POST', `/app/leads/${roomy}/release`);
      flow.as('owner');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${roomy}`);
      flow.expectValue('ten', TEAM_SIZE, MAX);
      flow.expectValue(
        'the admin on',
        `[.data.involved_membership_ids[] | select(. == "${admin}")] | length`,
        1,
      );
    });

    it('a member who leaves owning a lead with ten involved leaves it with ten', async () => {
      const leaving = await newFrontDesk('Leaving');
      const lead = await leadFor('Riya', { owner_membership_id: leaving.publicId });
      flow.as('owner');
      await flow.expect(200, 'ten on the team', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: teamOf(MAX),
      });
      await flow.expect(
        204,
        'the member leaves',
        'DELETE',
        `/tenancy/organization/memberships/${leaving.publicId}?reason=mistake`,
      );
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('no owner', '.data.owner_membership_id == null', true);
      expect(await storedTeamSize(lead)).toBe(MAX);
    });

    it('a claim and an add at once on nine: never more than ten', async () => {
      const lead = await adminLeadWithTeam('Sana', MAX - 1);
      const answers = await Promise.all([
        new AppFlow(app, fixture).as('owner').call('POST', `/app/leads/${lead}/claim`),
        new AppFlow(app, fixture)
          .as('front_desk')
          .call('POST', `/app/leads/${lead}/involved-members`, { membership_id: extras[6]! }),
      ]);
      noServerError(answers);
      expect(await storedTeamSize(lead)).toBeLessThanOrEqual(MAX);
    });
  });

  describe('the add and remove routes — refusals', () => {
    it('DELETE of a member of another organization is a 400, and nothing is removed', async () => {
      const lead = await leadFor('Tara');
      flow.as('owner');
      await flow.expect(200, 'two on the team', 'PATCH', `/app/leads/${lead}`, {
        involved_membership_ids: teamOf(2),
      });
      await flow.expect(
        400,
        'remove a member of another clinic',
        'DELETE',
        `/app/leads/${lead}/involved-members/${otherFixture.members.front_desk.membershipPublicId}`,
      );
      flow.expectValue('field', FIELDS, 'membership_id');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('both stay', TEAM, teamOf(2).sort().join(','));
    });

    it('an X-Idempotency-Key reused with another body is a 422, and the replay changes nothing', async () => {
      const lead = await leadFor('Uma');
      const members = `/app/leads/${lead}/involved-members`;
      const key = `review-${S}-reuse`;
      flow.as('owner');
      await flow.expect(
        200,
        'add the doctor',
        'POST',
        members,
        {
          membership_id: fixture.members.doctor.membershipPublicId,
        },
        { idempotencyKey: key },
      );
      await flow.expect(
        422,
        'the same key, another member',
        'POST',
        members,
        {
          membership_id: counsellor,
        },
        { idempotencyKey: key },
      );
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue('only the doctor', TEAM, fixture.members.doctor.membershipPublicId);
    });

    it('lead_involved_full reads in Spanish too', async () => {
      const lead = await adminLeadWithTeam('Vani', MAX);
      flow.as('owner');
      await flow.expect(
        409,
        'an eleventh (es)',
        'POST',
        `/app/leads/${lead}/involved-members`,
        {
          membership_id: extras[6]!,
        },
        { language: 'es' },
      );
      flow.expectValue('reason', REASON, 'lead_involved_full');
      expect(flow.last('.error.detail')).toBe(
        'Este cliente potencial ya tiene 10 personas trabajando en él: quita a alguien primero',
      );
    });
  });

  describe('L-d — a claim from a task reads the lead with the caller’s branches', () => {
    it('a lead moved to another branch after its claim task opened: a Vesu-only member gets a 404 from the task', async () => {
      const lead = await leadFor('Wamiqa', {
        owner_membership_id: fixture.members.front_desk.membershipPublicId,
      });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      expect(task).toMatch(/^task_/);
      flow.as('owner');
      await flow.expect(200, 'the lead moves to Adajan', 'PATCH', `/app/leads/${lead}`, {
        branch_id: adajan,
      });
      flow.as('counsellor');
      await flow.expect(404, 'Claim it from Vesu', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
      });
      flow.as('owner');
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${lead}`);
      flow.expectValue(
        'still the front desk’s',
        '.data.owner_membership_id',
        fixture.members.front_desk.membershipPublicId,
      );
    });

    it('held by another in the new branch: a 404 that names nobody, not a lead_held with the holder', async () => {
      const lead = await leadFor('Yamini', {
        owner_membership_id: fixture.members.front_desk.membershipPublicId,
      });
      await endHold(lead);
      const task = await ruleTaskOf('claim', lead);
      flow.as('owner');
      await flow.expect(
        200,
        'moved to Adajan and the admin holds it',
        'PATCH',
        `/app/leads/${lead}`,
        {
          branch_id: adajan,
          owner_membership_id: admin,
        },
      );
      flow.as('counsellor');
      await flow.expect(404, 'Claim it from Vesu', 'POST', `/app/tasks/${task}/resolve`, {
        outcome: 'done',
      });
      flow.expectValue('no details', '.error | has("details")', false);
    });
  });
});
