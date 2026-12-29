import { describe, expect, it } from 'vitest';
import { takeAsListed } from '@/shared/utils/validation/record-fields.util.js';

describe('takeAsListed', () => {
  it('takes each value as often as it is listed, and no other', () => {
    const take = takeAsListed(['a', 'b', 'a']);
    expect(['a', 'a', 'a', 'b', 'b', 'c'].map(take)).toEqual([
      true,
      true,
      false,
      true,
      false,
      false,
    ]);
  });

  it('takes nothing of an empty list', () => {
    expect(takeAsListed<string>([])('a')).toBe(false);
  });
});
