import { describe, expect, it } from 'vitest';
import { hasNulCharacter } from '@/shared/utils/text/storable-text.util.js';

const NUL = '\u0000';
const LONE_HIGH_SURROGATE = '\ud83d';

/** The check every request text goes through before it reaches Postgres. */
describe('hasNulCharacter', () => {
  it.each([NUL, `a${NUL}`, `${NUL}b`, `team${NUL}name`])('finds the NUL in %j', (text) => {
    expect(hasNulCharacter(text)).toBe(true);
  });

  it('finds a NUL at any depth of a JSON value, object keys included', () => {
    expect(hasNulCharacter(['a', ['b', `c${NUL}`]])).toBe(true);
    expect(hasNulCharacter({ properties: { plan: `gold${NUL}` } })).toBe(true);
    expect(hasNulCharacter({ [`key${NUL}`]: 'value' })).toBe(true);
  });

  it.each([
    [''],
    ['Price please?'],
    ['\u200b\u200b\u200b'],
    [LONE_HIGH_SURROGATE],
    [7],
    [true],
    [null],
    [undefined],
    [{ list: ['a', { b: 'c' }], count: 2 }],
  ])('finds none in %j', (value) => {
    expect(hasNulCharacter(value)).toBe(false);
  });

  it('walks a value nested far deeper than the call stack without throwing (no 500)', () => {
    const nested = (leaf: unknown): unknown => {
      let value: unknown = leaf;
      for (let level = 0; level < 100_000; level += 1) value = [value];
      return value;
    };
    expect(hasNulCharacter({ properties: { plan: nested('gold') } })).toBe(false);
    expect(hasNulCharacter({ properties: { plan: nested(`gold${NUL}`) } })).toBe(true);
  });
});
