import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import {
  APP_FIXTURE_ROLES,
  type AppFixture,
  type AppFixtureRole,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow, calendarDay } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/** The longest note a line keeps. */
const LONG_NOTE = 'Take with water. '.repeat(12).slice(0, 199).padEnd(200, '.');

/**
 * The server's half of the printed doses, dates and days (iteration fix-printed-doses-and-dates):
 * a line's days as a number, a branch's contact for every printer, and the notice of a new lead
 * owner — each through the routes, as the roles that meet it.
 */
describe('App — printed doses, dates and days', () => {
  const S = String(Date.now());
  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;
  let people = 0;

  async function contact(firstName: string): Promise<string> {
    people += 1;
    await flow.as('owner').expect(200, `contact ${firstName}`, 'POST', '/app/contacts', {
      first_name: firstName,
      last_name: 'Desai',
      phones: [{ phone: `+917${S.slice(-7)}${String(people).padStart(2, '0')}`, is_primary: true }],
    });
    return flow.last('.data.id');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('a line’s days are a number (48, 50)', () => {
    let prescriptions = '';
    const line = (extra: Record<string, unknown>) => ({
      doctor_membership_id: fixture.members.doctor.membershipPublicId,
      prescription_date: calendarDay(fixture, 0),
      items: [{ medicine_name: 'Doxy 100', dose_morning: 1, dose_night: 1, ...extra }],
    });

    beforeAll(async () => {
      await flow.expect(200, 'a file', 'POST', '/app/patients', {
        contact_id: await contact('Asha'),
        home_branch_id: fixture.branches.vesu,
      });
      prescriptions = `/app/patients/${flow.last('.data.id')}/prescriptions`;
      flow.as('doctor');
    });

    it('keeps the days apart from a note of 200 letters', async () => {
      const body = line({ days: 30, remarks: LONG_NOTE });
      await flow.expect(200, 'days and a full note', 'POST', prescriptions, body);
      flow.expectValue('the days', '.data.items[0].days', 30);
      flow.expectValue('the whole note', '.data.items[0].remarks', LONG_NOTE);
    });

    it('still takes and returns a line whose days are only in its note', async () => {
      await flow.expect(200, 'an old line', 'POST', prescriptions, line({ remarks: '7 दिन' }));
      flow.expectValue('the note as written', '.data.items[0].remarks', '7 दिन');
      flow.expectValue('no days of its own', '.data.items[0].days', 'null');
    });

    it('keeps the days when a tab from before the field saves the draft', async () => {
      await flow.expect(
        200,
        'a draft',
        'POST',
        prescriptions,
        line({ days: 30, remarks: 'With water' }),
      );
      const draft = `${prescriptions}/${flow.last('.data.id')}`;
      const { items } = line({ remarks: 'With milk' });
      await flow.expect(200, 'an old tab', 'PATCH', draft, { items });
      flow.expectValue('its days stay', '.data.items[0].days', 30);
      flow.expectValue('its note changed', '.data.items[0].remarks', 'With milk');
      const tablets = line({ remarks: '2 tablets after food' });
      await flow.expect(200, 'a note with a number', 'PATCH', draft, { items: tablets.items });
      flow.expectValue('is no count of days', '.data.items[0].days', 30);
      // That tab's own way to write days replaces them, and a tab with the field can clear them.
      for (const remarks of ['7日朝', '7 din', 'يوم واحد', 'يومين']) {
        await flow.expect(200, 'days first', 'PATCH', draft, { items: line({ days: 30 }).items });
        await flow.expect(200, remarks, 'PATCH', draft, { items: line({ remarks }).items });
        flow.expectValue('no second count', '.data.items[0].days', 'null');
      }
      await flow.expect(200, 'days first', 'PATCH', draft, { items: line({ days: 30 }).items });
      await flow.expect(200, 'an old tab’s days', 'PATCH', draft, line({ remarks: '10 days' }));
      flow.expectValue('no second count', '.data.items[0].days', 'null');
      await flow.expect(200, 'days again', 'PATCH', draft, { items: line({ days: 5 }).items });
      await flow.expect(200, 'cleared', 'PATCH', draft, { items: line({ days: null }).items });
      flow.expectValue('cleared', '.data.items[0].days', 'null');
    });

    it('refuses days no line runs', async () => {
      for (const days of [0, 366, 1.5]) {
        await flow.expect(400, `${days} days`, 'POST', prescriptions, line({ days }));
      }
    });

    it('takes them on a kit too', async () => {
      await flow.expect(200, 'a kit', 'POST', '/app/prescription-kits', {
        name: `Acne ${S}`,
        items: [{ medicine_name: 'Doxy 100', days: 10 }],
      });
      flow.expectValue('the kit’s days', '.data.items[0].days', 10);
    });
  });

  describe('a branch’s contact is the same for every printer (44)', () => {
    const contactOf = (branch: string) => `/app/branches/${branch}/contact`;

    it('answers every role for a branch they do not work at, with nothing else of it', async () => {
      await operatorQuery`
        UPDATE app.branches SET gst_number = '24ABCDE1234F1Z5', phone = '+919812345678'
        WHERE public_id = ${fixture.branches.adajan}`;
      for (const role of APP_FIXTURE_ROLES) {
        await flow.as(role).expect(200, role, 'GET', contactOf(fixture.branches.adajan));
        expect(flow.lastBody()).toMatchObject({
          data: {
            id: fixture.branches.adajan,
            phone: '+919812345678',
            gst_number: '24ABCDE1234F1Z5',
          },
        });
        // Bug 76: the printed header too — name and address — and nothing else of the branch.
        expect(Object.keys((flow.lastBody() as { data: object }).data).sort()).toEqual([
          'address_line_one',
          'address_line_two',
          'area',
          'city',
          'gst_number',
          'id',
          'name',
          'phone',
          'postal_code',
          'state',
        ]);
      }
      await flow
        .as('doctor')
        .expect(403, 'the rest', 'GET', `/app/branches/${fixture.branches.adajan}`);
    });

    it('answers for a closed branch, and 404 for an unknown one', async () => {
      await operatorQuery`
        UPDATE app.branches SET is_active = false WHERE public_id = ${fixture.branches.adajan}`;
      await flow.as('doctor').expect(200, 'closed', 'GET', contactOf(fixture.branches.adajan));
      await flow.expect(404, 'unknown', 'GET', contactOf('brn_aaaaaaaaaaaaaaaaaaaaa'));
      // Bug 76: every member reads it — of their own clinic only, a closed branch included.
      const otherClinic = new AppFlow(app, await createAppFixture(app));
      await otherClinic
        .as('owner')
        .expect(404, 'another clinic’s closed branch', 'GET', contactOf(fixture.branches.adajan));
      await operatorQuery`
        UPDATE app.branches SET is_active = true WHERE public_id = ${fixture.branches.adajan}`;
      await otherClinic
        .as('owner')
        .expect(404, 'another clinic’s branch', 'GET', contactOf(fixture.branches.adajan));
    });
  });

  describe('a new lead owner is told (46)', () => {
    interface Notice {
      title: string;
      message: string;
      action_url: string;
      is_read: boolean;
    }

    const memberOf = (role: AppFixtureRole) => fixture.members[role].membershipPublicId;

    async function lead(firstName: string, owner: AppFixtureRole = 'owner'): Promise<string> {
      await flow.as('owner').expect(200, `lead ${firstName}`, 'POST', '/app/leads', {
        contact_id: await contact(firstName),
        branch_id: fixture.branches.vesu,
        source: 'walk_in',
        owner_membership_id: memberOf(owner),
      });
      return flow.last('.data.id');
    }

    /** The unread notices a member has of a lead, as their own bell reads them. */
    async function noticesOf(role: AppFixtureRole, leadId: string): Promise<Notice[]> {
      const reader = new AppFlow(app, fixture).as(role);
      await reader.expect(200, `${role}’s bell`, 'GET', '/notify/notifications?limit=50');
      const { data } = reader.lastBody() as unknown as { data: Notice[] };
      return data.filter((notice) => !notice.is_read && notice.action_url.includes(leadId));
    }

    const assign = (as: AppFixtureRole, leadId: string, owner: string) =>
      new AppFlow(app, fixture)
        .as(as)
        .call('PATCH', `/app/leads/${leadId}`, { owner_membership_id: owner });

    it('leaves one unread notice that names the person and opens the lead', async () => {
      const id = await lead('Meera');
      const answer = await assign('front_desk', id, memberOf('counsellor'));
      expect(answer.status).toBe(200);
      const notices = await noticesOf('counsellor', id);
      expect(notices).toHaveLength(1);
      expect(notices[0]?.message).toContain('Meera Desai');
      expect(new URL(notices[0]?.action_url ?? '').pathname).toMatch(
        new RegExp(`^/organization/[^/]+/leads/${id}$`),
      );
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${id}`);
      flow.expectValue(
        'the old owner stays involved',
        '.data.involved_membership_ids[0]',
        memberOf('owner'),
      );
      expect(Date.parse(flow.last('.data.held_until'))).toBeGreaterThan(Date.now());
    });

    it('tells a member a new lead was created for them', async () => {
      const id = await lead('Kavya', 'counsellor');
      expect(await noticesOf('counsellor', id)).toHaveLength(1);
    });

    it('tells nobody who assigns or claims it themselves, nor of another change', async () => {
      const id = await lead('Nisha');
      expect(await noticesOf('owner', id)).toHaveLength(0);
      expect((await assign('counsellor', id, memberOf('counsellor'))).status).toBe(200);
      expect(await noticesOf('counsellor', id)).toHaveLength(0);
      await flow
        .as('owner')
        .expect(200, 'a note', 'PATCH', `/app/leads/${id}`, { source: 'google' });
      expect(await noticesOf('counsellor', id)).toHaveLength(0);
    });

    it('sends one notice for a double click, two people choosing the same owner at once', async () => {
      const id = await lead('Riya');
      const answers = await Promise.all([
        assign('owner', id, memberOf('counsellor')),
        assign('front_desk', id, memberOf('counsellor')),
        assign('front_desk', id, memberOf('counsellor')),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
      expect(await noticesOf('counsellor', id)).toHaveLength(1);
    });

    it('two people choosing two owners at once: each change is told once', async () => {
      const id = await lead('Tara');
      const answers = await Promise.all([
        assign('owner', id, memberOf('counsellor')),
        assign('admin', id, memberOf('front_desk')),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      expect(await noticesOf('counsellor', id)).toHaveLength(1);
      expect(await noticesOf('front_desk', id)).toHaveLength(1);
    });

    it('handing over a lead’s task tells the new owner too, and keeps the old one involved', async () => {
      const id = await lead('Sana');
      const [found] = await operatorQuery<{ contact_id: string }[]>`
        SELECT c.public_id AS contact_id FROM app.leads l JOIN app.contacts c ON c.id = l.contact_id
        WHERE l.public_id = ${id}`;
      await flow.as('owner').expect(200, 'a task of the lead', 'POST', '/app/tasks', {
        title: 'Call Sana',
        due_at: new Date(Date.now() + 3_600_000).toISOString(),
        owner_membership_id: memberOf('owner'),
        contact_id: found?.contact_id,
        lead_id: id,
      });
      const task = flow.last('.data.id');
      await flow.expect(200, 'hand it over', 'POST', `/app/tasks/${task}/reassign`, {
        owner_membership_id: memberOf('counsellor'),
      });
      expect(await noticesOf('counsellor', id)).toHaveLength(1);
      await flow.expect(200, 'the lead', 'GET', `/app/leads/${id}`);
      flow.expectValue('the new owner', '.data.owner_membership_id', memberOf('counsellor'));
      flow.expectValue(
        'the old owner stays involved',
        '.data.involved_membership_ids[0]',
        memberOf('owner'),
      );
    });

    it('a member who does not work at the lead’s branch is not told a name they may not read', async () => {
      const id = await lead('Hidden');
      await flow.as('owner').expect(200, 'another branch', 'PATCH', `/app/leads/${id}`, {
        branch_id: fixture.branches.adajan,
      });
      expect((await assign('owner', id, memberOf('counsellor'))).status).toBe(200);
      await new AppFlow(app, fixture)
        .as('counsellor')
        .expect(404, 'the lead', 'GET', `/app/leads/${id}`);
      expect(await noticesOf('counsellor', id)).toHaveLength(0);
      // An admin reads every branch.
      expect((await assign('owner', id, memberOf('admin'))).status).toBe(200);
      expect(await noticesOf('admin', id)).toHaveLength(1);
    });

    it('a member who may not open leads gets no notice, and the lead is still given', async () => {
      const id = await lead('Isha');
      await operatorQuery`
        DELETE FROM tenancy.role_permissions WHERE permission_code = 'lead:read'
        AND role_id = (SELECT id FROM tenancy.roles WHERE public_id = ${fixture.roles.accountant})`;
      const answer = await assign('owner', id, memberOf('accountant'));
      expect(answer.status).toBe(200);
      expect(await noticesOf('accountant', id)).toHaveLength(0);
    });
  });
});
