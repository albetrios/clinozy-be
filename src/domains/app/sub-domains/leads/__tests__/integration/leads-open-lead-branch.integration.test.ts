import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

/**
 * Iteration 21, S3b review (L6): a second open lead is a `409 lead_open_exists` for everyone, but
 * only a caller who may open the open lead's branch learns which lead it is — its number in the
 * words, `lead_id` and `lead_number` in `details`. A member of another branch reads that one is
 * open in another branch, and nothing more.
 */
describe('Leads — the open lead a refusal names, by branch', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let frontDesk: AppFlow;
  let people = 0;

  /** A contact with an open lead in `branch`; the contact's and the lead's public ids and number. */
  async function contactWithLead(
    branch: 'vesu' | 'adajan',
  ): Promise<{ contact: string; lead: string; leadNumber: string }> {
    people += 1;
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: `Asha ${people}`,
      phones: [{ phone: `+9198250${String(people).padStart(5, '0')}`, is_primary: true }],
    });
    const contact = owner.last('.data.id');
    await owner.expect(200, 'an open lead', 'POST', '/app/leads', {
      contact_id: contact,
      branch_id: fixture.branches[branch],
      source: 'walk_in',
    });
    return { contact, lead: owner.last('.data.id'), leadNumber: owner.last('.data.lead_number') };
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    frontDesk = new AppFlow(app, fixture).as('front_desk');
  });

  afterAll(async () => {
    await app.close();
  });

  it('the open lead is in a branch the caller cannot open: the same 409, no number, no details', async () => {
    const { contact, leadNumber } = await contactWithLead('adajan');
    await frontDesk.expect(409, 'a second open lead, from Vesu', 'POST', '/app/leads', {
      contact_id: contact,
      branch_id: fixture.branches.vesu,
    });
    expect(frontDesk.last('.error.reason')).toBe('lead_open_exists');
    expect(frontDesk.last('.error.detail')).toBe(
      'This person already has an open lead in another branch',
    );
    expect(frontDesk.last('.error.detail')).not.toContain(`#${leadNumber}`);
    expect(frontDesk.last('.error.details')).toBe('null');
  });

  it('the open lead is in the caller’s branch, or the caller reads every branch: it is named', async () => {
    const inVesu = await contactWithLead('vesu');
    await frontDesk.expect(409, 'a second open lead, same branch', 'POST', '/app/leads', {
      contact_id: inVesu.contact,
      branch_id: fixture.branches.vesu,
    });
    expect(frontDesk.last('.error.detail')).toContain(`#${inVesu.leadNumber}`);
    expect(frontDesk.last('.error.details.lead_id')).toBe(inVesu.lead);

    const inAdajan = await contactWithLead('adajan');
    await owner.expect(409, 'a second open lead, by the owner', 'POST', '/app/leads', {
      contact_id: inAdajan.contact,
      branch_id: fixture.branches.vesu,
    });
    expect(owner.last('.error.detail')).toContain(`#${inAdajan.leadNumber}`);
    expect(owner.last('.error.details.lead_id')).toBe(inAdajan.lead);
  });
});
