import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';

const NUL = '\u0000';
const THREE_ZERO_WIDTH_SPACES = '\u200b\u200b\u200b';
const REFUSED_FIELDS = '[.error.errors[].field] | join(",")';

/**
 * NUL (U+0000) and invisible-only text over HTTP: a NUL reached Postgres and answered a masked 500,
 * and a contact or clinic named with three zero-width spaces was saved looking empty. Each is now
 * the normal 400 validation error on its field, and nothing is saved.
 */
describe('Request text checks — NUL and invisible-only text', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;
  let flow: AppFlow;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    flow = new AppFlow(app, fixture);
  });

  afterAll(async () => {
    await app.close();
  });

  /** The last answer is the normal validation 400 naming `field`. */
  function expectRefusedOn(field: string): void {
    flow.expectValue('type', '.error.type', 'validation_error');
    flow.expectValue('code', '.error.code', 'invalid_field');
    expect(flow.last(REFUSED_FIELDS).split(',')).toContain(field);
  }

  it.each([
    ['a NUL inside the name', `Renamed${NUL}`],
    ['three zero-width spaces', THREE_ZERO_WIDTH_SPACES],
    ['whitespace around invisible characters', ' \u2060\ufeff\u00ad '],
  ])('refuses a clinic rename with %s and keeps the old name', async (_label, name) => {
    await flow.expect(200, 'before', 'GET', '/tenancy/organization');
    const before = flow.last('.data.name');
    await flow.expect(400, 'rename', 'PATCH', '/tenancy/organization', { name });
    expectRefusedOn('body.name');
    await flow.expect(200, 'after', 'GET', '/tenancy/organization');
    flow.expectValue('the old name', '.data.name', before);
  });

  it.each([
    ['a NUL inside the name', `Riya${NUL}`],
    ['three zero-width spaces', THREE_ZERO_WIDTH_SPACES],
  ])('refuses a new contact named with %s and saves nothing', async (_label, firstName) => {
    await flow.expect(400, 'create', 'POST', '/app/contacts', {
      first_name: firstName,
      phones: [{ phone: '+919812345678', is_primary: true }],
    });
    expectRefusedOn('body.first_name');
    await flow.expect(200, 'list', 'GET', '/app/contacts');
    flow.expectValue('no contact was saved', '.data | length', 0);
  });

  it.each(['/app/contacts', '/app/patients', '/app/leads', '/app/tasks'])(
    'refuses a NUL in the search of %s on querystring.q',
    async (path) => {
      await flow.expect(400, 'search', 'GET', `${path}?q=ri%00ya`);
      expectRefusedOn('querystring.q');
    },
  );

  it('refuses a NUL inside a saved view filter, a jsonb value', async () => {
    await flow.expect(400, 'saved view', 'POST', '/app/memberships/me/saved-views', {
      list_key: 'patients',
      label: 'Mine',
      filters: { q: `ri${NUL}` },
    });
    expect(flow.last(REFUSED_FIELDS)).toContain('body.filters');
  });

  it('answers a NUL in a Spanish request in Spanish', async () => {
    await flow.call('PATCH', '/tenancy/organization', { name: `A${NUL}` }, { language: 'es' });
    flow.expectValue(
      'the field message',
      '.error.errors[0].message',
      'No debe contener el carácter NUL (U+0000)',
    );
  });
});
