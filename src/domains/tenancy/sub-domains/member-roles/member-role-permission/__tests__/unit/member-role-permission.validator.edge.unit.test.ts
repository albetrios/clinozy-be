import { describe, expect, it } from 'vitest';
import {
  validatePatchMemberRolePermissions,
  validatePutMemberRolePermissions,
} from '@/domains/tenancy/sub-domains/member-roles/member-role-permission/member-role-permission.validator.js';
import { ValidationError } from '@/shared/errors/index.js';
import enErrors from '@/shared/locales/en/errors.json' with { type: 'json' };

describe('member-role-permission.validator edge cases', () => {
  it('rejects unknown root keys (strict)', () => {
    expect(() =>
      validatePutMemberRolePermissions({
        permission_codes: ['user:read'],
        unknown_field: 'oops',
      }),
    ).toThrow(ValidationError);
  });

  it('accepts an empty permission_codes array (business allows clearing permissions)', () => {
    expect(validatePutMemberRolePermissions({ permission_codes: [] })).toEqual({
      permission_codes: [],
    });
  });

  it('rejects payloads missing permission_codes', () => {
    expect(() => validatePutMemberRolePermissions({})).toThrow(ValidationError);
  });

  it('rejects non-string entries inside permission_codes', () => {
    expect(() => validatePutMemberRolePermissions({ permission_codes: ['user:read', 42] })).toThrow(
      ValidationError,
    );
  });
});

describe('validatePatchMemberRolePermissions', () => {
  /** The key, or its English text when another suite in this worker initialized i18next. */
  const messageOf = (key: keyof typeof enErrors.validation) =>
    expect.toBeOneOf([`errors:validation.${key}`, enErrors.validation[key]]);

  function fieldErrors(body: unknown) {
    try {
      validatePatchMemberRolePermissions(body);
    } catch (error) {
      expect(error).toBeInstanceOf(ValidationError);
      return (error as ValidationError).errors?.map(({ field, message }) => ({ field, message }));
    }
    throw new Error('the body was accepted');
  }

  it.each([
    { add_permission_codes: ['user:read'] },
    { remove_permission_codes: ['user:read'] },
    { add_permission_codes: ['user:read'], remove_permission_codes: ['user:write'] },
    { add_permission_codes: [], remove_permission_codes: ['user:write'] },
  ])('accepts %j', (body) => {
    expect(validatePatchMemberRolePermissions(body)).toEqual(body);
  });

  it.each([
    {},
    { add_permission_codes: [] },
    { add_permission_codes: [], remove_permission_codes: [] },
  ])('refuses %j: at least one code', (body) => {
    expect(fieldErrors(body)).toEqual([
      { field: 'add_permission_codes', message: messageOf('sendAtLeastOneCode') },
    ]);
  });

  it('refuses a code in both lists, spaces around it or not', () => {
    expect(
      fieldErrors({
        add_permission_codes: ['user:read'],
        remove_permission_codes: ['user:write', ' user:read '],
      }),
    ).toEqual([{ field: 'remove_permission_codes', message: messageOf('addOrRemoveCodeNotBoth') }]);
  });

  it.each(['add_permission_codes', 'remove_permission_codes'])(
    'holds %s to the list rules: each code once, 1 to 100 characters, 200 at most',
    (field) => {
      expect(fieldErrors({ [field]: ['user:read', 'user:read'] })).toEqual([
        { field, message: messageOf('eachCodeOnce') },
      ]);
      const tooMany = Array.from({ length: 201 }, (_, index) => `code:${index}`);
      for (const codes of [[''], ['x'.repeat(101)], tooMany, [42]]) {
        expect(fieldErrors({ [field]: codes })?.map((error) => error.field)).toEqual([field]);
      }
    },
  );

  it('rejects unknown root keys (strict)', () => {
    expect(() =>
      validatePatchMemberRolePermissions({
        add_permission_codes: ['user:read'],
        permission_codes: ['user:read'],
      }),
    ).toThrow(ValidationError);
  });
});
