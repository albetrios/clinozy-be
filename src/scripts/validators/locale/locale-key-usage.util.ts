/**
 * Locale key-usage gate: every `<namespace>:<key>` referenced in runtime source must resolve to a
 * key defined in the base-locale JSON. Complements the parity check (en ↔ es) — parity cannot catch
 * a key that is missing from BOTH locales, which renders to users as the raw `errors:foo` string.
 * Run by `src/tests/unit/validators/locale-hardcoded-fallbacks.policy.unit.test.ts` (the unit lane).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  BASE_LOCALE,
  collectLeafKeys,
  LOCALE_PARITY_FILES,
  LOCALES_ROOT,
} from './locale-key-parity.util.js';

const SRC_ROOT = join(process.cwd(), 'src');

/**
 * Runtime code only. Tests deliberately reference fixture/probe keys, and tooling/codegen scripts
 * embed example keys in generated docs — neither leaks to users, so both are excluded.
 */
const EXCLUDED_PATH_PATTERNS = [/\/__tests__\//, /\/tests\//, /\/scripts\//, /\.test\.ts$/];

/**
 * Matches an i18n key reference `<namespace>:<dotted.key>`. The leading boundary rejects
 * identifier-embedded false positives such as `email:queued` (whose `mail:queued` tail would
 * otherwise match) — a genuine reference is always preceded by a quote, backtick, or other
 * non-identifier character.
 */
const KEY_REFERENCE_PATTERN = /(?<![A-Za-z0-9_])(errors|success|common|mail):[A-Za-z0-9_.]+/g;

/** The i18next plural form every language has, which a counted key falls back to. */
const PLURAL_FALLBACK_SUFFIX = '_other';

/** One runtime `<namespace>:<key>` reference that has no matching key in the base locale. */
export type UndefinedKeyReference = { file: string; line: number; key: string };

function isExcluded(filePath: string): boolean {
  return EXCLUDED_PATH_PATTERNS.some((pattern) => pattern.test(filePath));
}

function collectTypeScriptFiles({
  directory,
  collected = [],
}: {
  directory: string;
  collected?: string[] | undefined;
}): string[] {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectTypeScriptFiles({ directory: absolutePath, collected });
    } else if (entry.name.endsWith('.ts')) {
      collected.push(absolutePath);
    }
  }
  return collected;
}

/** Flattens every base-locale namespace JSON into the set of `<namespace>:<dotted.key>` it declares. */
export function loadDefinedKeys(): Set<string> {
  const defined = new Set<string>();
  for (const fileName of LOCALE_PARITY_FILES) {
    const namespace = fileName.replace(/\.json$/, '');
    const leafKeys = new Set<string>();
    collectLeafKeys({
      value: JSON.parse(
        readFileSync(join(LOCALES_ROOT, BASE_LOCALE, fileName), 'utf-8'),
      ) as unknown,
      prefix: '',
      keys: leafKeys,
    });
    for (const leafKey of leafKeys) defined.add(`${namespace}:${leafKey}`);
  }
  return defined;
}

/**
 * Scans runtime `src/**` TypeScript (excluding tests and tooling scripts) for `<namespace>:<key>`
 * references and returns each one absent from the base-locale JSON — the defect that leaks a raw
 * translation key to users.
 */
export function findUndefinedKeyReferences(): UndefinedKeyReference[] {
  const defined = loadDefinedKeys();
  const violations: UndefinedKeyReference[] = [];

  for (const absolutePath of collectTypeScriptFiles({ directory: SRC_ROOT })) {
    const relativePath = relative(process.cwd(), absolutePath);
    if (isExcluded(relativePath)) continue;

    const lines = readFileSync(absolutePath, 'utf-8').split('\n');
    lines.forEach((text, index) => {
      for (const match of text.matchAll(KEY_REFERENCE_PATTERN)) {
        const key = match[0];
        // A key ending in `.` is a dynamic prefix (`errors:resources.${noun}`): it is defined when
        // keys exist under it.
        // A counted key (`count` option) may be stored only in its plural forms; `_other` is the one
        // form every language has and the one any count falls back to, so it must exist.
        const isDefined = key.endsWith('.')
          ? [...defined].some((definedKey) => definedKey.startsWith(key))
          : defined.has(key) || defined.has(`${key}${PLURAL_FALLBACK_SUFFIX}`);
        if (!isDefined) {
          violations.push({ file: relativePath, line: index + 1, key });
        }
      }
    });
  }

  return violations;
}

/** A 404 resource noun that has no `errors:resources.<noun>` in a locale. */
export type UntranslatedNotFoundResource = {
  file: string;
  line: number;
  resource: string;
  locale: string;
};

/**
 * Where runtime code writes the English noun a `NotFoundError` names, which the error handler
 * translates through `errors:resources.<noun>`: the literal argument, and a `*_RESOURCE` constant
 * passed in its place. A `messageKey`-shaped value (`errors:…`) is not a noun and is skipped.
 */
const NOT_FOUND_RESOURCE_PATTERNS: readonly RegExp[] = [
  /new NotFoundError\(\s*'([^']+)'/g,
  /\bconst [A-Z_]+_RESOURCE = '([^']+)'/g,
];

/**
 * The clinic records' 404 nouns: `BaseRecordService` throws `NotFoundError(descriptor.label)` (the
 * first `label` of the `super(…)` call) and `NotFoundError(parent.label)`. The `label` of a
 * reference (`{ field: 'patient_id', label: 'patient' }`) names a field in a 400, not a 404 noun.
 */
const RECORD_LABEL_PATTERNS: readonly RegExp[] = [
  /\bsuper\(\w+, \{[\s\S]*?\blabel: '([^']+)'/g,
  /\bparent: \{[^}]*\blabel: '([^']+)'/g,
];

/** The record services, whose labels {@link RECORD_LABEL_PATTERNS} read. */
const RECORD_SERVICE_PATH_PATTERN = /^src\/domains\/app\/.*\.service\.ts$/;

/** The resource nouns each locale translates, read from its `errors.json` `resources`. */
function loadResourceNounsByLocale(): Map<string, Set<string>> {
  const locales = readdirSync(LOCALES_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
  return new Map(
    locales.map((locale) => {
      const errors = JSON.parse(
        readFileSync(join(LOCALES_ROOT, locale, 'errors.json'), 'utf-8'),
      ) as { resources?: Record<string, unknown> };
      return [locale, new Set(Object.keys(errors.resources ?? {}))] as const;
    }),
  );
}

/**
 * Scans runtime `src/**` TypeScript for the nouns a `NotFoundError` names — literal, `*_RESOURCE`
 * constant, or a clinic record's `label` — and returns each one missing from a locale's
 * `errors.json` `resources` (an untranslated noun read as "resources.Patient not found"). Every
 * locale folder under `src/shared/locales/` is checked.
 */
export function findUntranslatedNotFoundResources(): UntranslatedNotFoundResource[] {
  const nounsByLocale = loadResourceNounsByLocale();
  const violations: UntranslatedNotFoundResource[] = [];
  for (const absolutePath of collectTypeScriptFiles({ directory: SRC_ROOT })) {
    const relativePath = relative(process.cwd(), absolutePath);
    if (isExcluded(relativePath)) continue;
    const patterns = RECORD_SERVICE_PATH_PATTERN.test(relativePath)
      ? [...NOT_FOUND_RESOURCE_PATTERNS, ...RECORD_LABEL_PATTERNS]
      : NOT_FOUND_RESOURCE_PATTERNS;
    const source = readFileSync(absolutePath, 'utf-8');
    for (const match of patterns.flatMap((pattern) => [...source.matchAll(pattern)])) {
      const resource = match[1] ?? '';
      if (resource.includes(':')) continue;
      const line = source.slice(0, match.index).split('\n').length;
      for (const [locale, nouns] of nounsByLocale) {
        if (!nouns.has(resource)) {
          violations.push({ file: relativePath, line, resource, locale });
        }
      }
    }
  }
  return violations;
}
