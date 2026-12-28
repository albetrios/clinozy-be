import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { ValidationError, type ValidationErrorItem } from '@/shared/errors/index.js';
import errorHandlerMiddleware from '@/shared/middlewares/core/error-handler.middleware.js';

const TEXTS: Record<string, string> = {
  'errors:linked': 'This {{label}} was not found',
  'errors:other': 'Not this {{label}}',
};

vi.mock('i18next', () => ({
  default: {
    isInitialized: true,
    t: (key: string, params: Record<string, string> = {}) =>
      (TEXTS[key] ?? key).replace(/\{\{(\w+)\}\}/g, (hole, name: string) => params[name] ?? hole),
  },
}));

vi.mock('@/infrastructure/observability/sentry/sentry.js', () => ({
  captureException: vi.fn(),
}));

/** The field message the API answers for one entry of an error about a linked patient. */
async function fieldMessage(item: Omit<ValidationErrorItem, 'field'>): Promise<string> {
  const app = Fastify({ logger: false });
  await app.register(errorHandlerMiddleware);
  app.get('/', async () => {
    throw new ValidationError('errors:linked', { label: 'patient' }, undefined, [
      { field: 'patient_id', ...item },
    ]);
  });
  const response = await app.inject({ method: 'GET', url: '/' });
  await app.close();
  return response.json().error.errors[0].message;
}

/**
 * A field entry that repeats the error's message gets the error's words (fix-lane-one-edge-cases
 * LO13): a form once showed "{{id}} is not a {{label}} of this organization".
 */
describe('error handler field message words', () => {
  it("fills an entry with the error's own words when it brings none", async () => {
    expect(await fieldMessage({ messageKey: 'errors:linked' })).toBe('This patient was not found');
  });

  it('keeps the words an entry brings', async () => {
    expect(
      await fieldMessage({ messageKey: 'errors:linked', messageParams: { label: 'doctor' } }),
    ).toBe('This doctor was not found');
  });

  it("never lends the error's words to another message", async () => {
    expect(await fieldMessage({ messageKey: 'errors:other' })).toBe('Not this {{label}}');
  });
});
