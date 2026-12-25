import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { testApiPath } from '@/tests/helpers/test-api-prefix.helper.js';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { injectAuthenticated } from '@/tests/helpers/test-http-inject.helper.js';

/** The envelope of a created record, as these tests read it. */
interface CreatedRecordBody {
  data: { id: string };
}

/**
 * A clinic create whose answer carries an `email` key — a branch, a contact, a supplier — was
 * treated as a secret and never kept for replay, so a retry with the same `X-Idempotency-Key` ran
 * the create a second time. The retry now gets the first answer back.
 */
describe('Clinic creates replay by idempotency key', () => {
  let app: FastifyInstance;
  let fixture: AppFixture;

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
  });

  afterAll(async () => {
    await app.close();
  });

  async function list(path: string): Promise<unknown[]> {
    const response = await injectAuthenticated(app, {
      method: 'GET',
      url: testApiPath(path),
      token: fixture.members.owner.token,
    });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { data: unknown[] }).data;
  }

  it.each([
    {
      path: '/app/branches',
      payload: {
        name: 'Citylight',
        address_line_one: '12 Ring Road',
        area: 'Citylight',
        city: 'Surat',
        postal_code: '395007',
        phone: '+919876543210',
        email: 'citylight@fixture.example',
      },
    },
    {
      path: '/app/contacts',
      payload: { first_name: 'Riya', phones: [{ phone: '+919812345678', is_primary: true }] },
    },
    { path: '/app/suppliers', payload: { name: 'Surat Pharma', email: 'sales@pharma.example' } },
  ])('POST $path twice with one key creates one record', async ({ path, payload }) => {
    const before = (await list(path)).length;
    const key = `replay-${randomUUID()}`;
    const send = () =>
      injectAuthenticated(app, {
        method: 'POST',
        url: testApiPath(path),
        token: fixture.members.owner.token,
        payload,
        headers: { 'x-idempotency-key': key },
      });

    const first = await send();
    expect(first.statusCode, first.body).toBe(200);
    expect(first.headers['x-idempotency-replay']).toBeUndefined();
    const second = await send();
    expect(second.statusCode, second.body).toBe(200);
    expect(second.headers['x-idempotency-replay']).toBe('true');
    expect((second.json() as CreatedRecordBody).data).toEqual(
      (first.json() as CreatedRecordBody).data,
    );
    expect(await list(path)).toHaveLength(before + 1);
  });
});
