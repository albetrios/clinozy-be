/** The one character Postgres refuses in `text` and `jsonb` alike. */
const NUL_CHARACTER = '\u0000';

/**
 * True when a NUL (U+0000) is in `value`: the string itself, or — for a JSON value — any string in
 * it, object keys included, at any depth. The check behind every request text the API refuses
 * instead of storing (`storableString()` in `validation.util.ts`).
 *
 * @remarks
 * - **Algorithm:** a string is searched; an array or a plain object is walked with its own stack,
 *   not by recursion, its keys searched like its values; any other value (number, boolean, `null`,
 *   `undefined`) holds no NUL.
 * - **Failure modes:** none: any nesting depth a request body can carry ends in `true` or `false`,
 *   never a `RangeError` that would answer `500`.
 * - **Side effects:** none.
 * - **Notes:** Postgres refuses NUL in `text` (SQLSTATE `22021`) and in `jsonb` (`22P05`), so a
 *   request carrying one is a `400`, never a `500`. A lone surrogate is not counted: node-postgres
 *   sends it to a `text` column as U+FFFD.
 */
export function hasNulCharacter(value: unknown): boolean {
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const item = pending.pop();
    if (typeof item === 'string') {
      if (item.includes(NUL_CHARACTER)) return true;
    } else if (typeof item === 'object' && item !== null) {
      // Each key and each value: an array's keys are its index strings, never a NUL.
      for (const entry of Object.entries(item)) pending.push(...entry);
    }
  }
  return false;
}
