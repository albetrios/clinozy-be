import { describe, expect, it } from 'vitest';
import { validateCreateOrganizationApiKey } from '@/domains/tenancy/sub-domains/organization/organization-api-key/organization-api-key.validator.js';
import { SYSTEM_PERMISSIONS } from '@/domains/tenancy/sub-domains/permission/seed/permission.reference.seed.js';
import { PERMISSION_CODES_MAX } from '@/domains/tenancy/tenancy.permissions.js';
import { ValidationError } from '@/shared/errors/index.js';

const baseValidPayload = {
  name: 'Service API key',
  scopes: ['read:users'],
};

describe('organization-api-key.validator scope edges', () => {
  it('rejects empty scopes array (min 1 required)', () => {
    expect(() => validateCreateOrganizationApiKey({ ...baseValidPayload, scopes: [] })).toThrow(
      ValidationError,
    );
  });

  it('rejects a scope string longer than 100 chars', () => {
    const overlongScope = 'a'.repeat(101);
    expect(() =>
      validateCreateOrganizationApiKey({ ...baseValidPayload, scopes: [overlongScope] }),
    ).toThrow(ValidationError);
  });

  it('rejects name longer than configured max (255 chars)', () => {
    const overlongName = 'n'.repeat(256);
    expect(() =>
      validateCreateOrganizationApiKey({ ...baseValidPayload, name: overlongName }),
    ).toThrow(ValidationError);
  });

  it('rejects more codes than one request may name (the cap is on what is sent)', () => {
    const scopes = Array.from({ length: PERMISSION_CODES_MAX + 1 }, (_, index) => `scope:${index}`);
    expect(() => validateCreateOrganizationApiKey({ ...baseValidPayload, scopes })).toThrow(
      ValidationError,
    );
  });

  it('accepts every permission of the catalog in one key, as the form offers them (lane ten, bug 16)', () => {
    const scopes = SYSTEM_PERMISSIONS.map((permission) => permission.code);
    expect(scopes.length).toBeGreaterThan(50);
    expect(validateCreateOrganizationApiKey({ ...baseValidPayload, scopes }).scopes).toEqual(
      scopes,
    );
  });

  it('rejects a blank scope code', () => {
    expect(() =>
      validateCreateOrganizationApiKey({ ...baseValidPayload, scopes: ['   '] }),
    ).toThrow(ValidationError);
  });

  it('rejects a scope listed twice with eachCodeOnce on `scopes`', () => {
    let thrown: unknown;
    try {
      validateCreateOrganizationApiKey({
        ...baseValidPayload,
        scopes: ['organization:read', 'organization:read', 'organization:read'],
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ValidationError);
    // The key, or its English when i18next is up in this worker (the error handler translates it).
    expect((thrown as ValidationError).errors).toEqual([
      expect.objectContaining({
        field: 'scopes',
        message: expect.stringMatching(/^(errors:validation\.eachCodeOnce|Each code once)$/),
      }),
    ]);
  });

  it('counts a scope that only differs by its surrounding spaces as a repeat (compared after trimming)', () => {
    expect(() =>
      validateCreateOrganizationApiKey({
        ...baseValidPayload,
        scopes: [' organization:read', 'organization:read'],
      }),
    ).toThrow(ValidationError);
  });

  it('accepts distinct scopes, trimmed', () => {
    expect(
      validateCreateOrganizationApiKey({
        ...baseValidPayload,
        scopes: ['organization:read', ' api-key:read '],
      }).scopes,
    ).toEqual(['organization:read', 'api-key:read']);
  });

  it('rejects unknown root keys (strict)', () => {
    expect(() =>
      validateCreateOrganizationApiKey({ ...baseValidPayload, unknown: 'oops' }),
    ).toThrow(ValidationError);
  });
});
