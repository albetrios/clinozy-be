import { globSync, readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const projects = readFileSync('tooling/vitest/projects.ts', 'utf8');
const integrationWorkflow = readFileSync(
  '.github/workflows/reusable-vitest-postgres-redis.yml',
  'utf8',
);
const prCi = readFileSync('.github/workflows/pr-ci.yml', 'utf8');
const rlsParity = readFileSync('.github/workflows/scheduled-rls-parity.yml', 'utf8');

/** The domains `VITEST_DOMAIN_FILTER` knows, read from tooling/vitest/projects.ts, plus `rest`. */
const domainTokens = [
  ...[
    ...(projects.match(/const ALL_DOMAIN_NAMES = \[([\s\S]*?)\] as const;/)?.[1] ?? '').matchAll(
      /'(\w+)'/g,
    ),
  ].map((match) => match[1] as string),
  'rest',
];

interface DatabaseShard {
  id: string;
  projects: string;
  domain_filter: string;
  security_slice: string;
}

const databaseShards = JSON.parse(
  integrationWorkflow.match(/shards_compact='(\[.*\])'/)?.[1] ?? '[]',
) as DatabaseShard[];

const tokens = (filter: string) => filter.split(',').filter((token) => token.length > 0);

const testFiles = globSync('src/**/*.test.ts').sort();

/** The test files each Vitest project selects under the given filter and security slice. */
async function selectedFiles(options: {
  domainFilter: string;
  securitySlice: string;
}): Promise<Map<string, string[]>> {
  vi.stubEnv('VITEST_DOMAIN_FILTER', options.domainFilter);
  vi.stubEnv('VITEST_SECURITY_SLICE', options.securitySlice);
  vi.resetModules();
  const { vitestProjects } = await import('@tooling/vitest/projects.js');
  return new Map(
    vitestProjects.map(({ test }) => {
      const include: string[] = test.include;
      const exclude: string[] = 'exclude' in test ? test.exclude : [];
      const matches = (globs: string[], file: string) =>
        globs.some((glob) => matchesGlob(file, glob));
      return [
        test.name,
        testFiles.filter((file) => matches(include, file) && !matches(exclude, file)),
      ];
    }),
  );
}

/**
 * Locks in the duration-balanced DB shards: whatever the grouping, every test file still runs
 * exactly once — the test count and coverage cannot drop by a regrouping.
 */
describe('DB test shards', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('the domain list was read', () => {
    expect(domainTokens).toEqual(expect.arrayContaining(['auth', 'tenancy', 'app', 'rest']));
  });

  it('the e2e + integration shards cover every domain and rest exactly once', () => {
    const covered = databaseShards
      .filter((shard) => shard.projects.includes('--project e2e'))
      .flatMap((shard) => tokens(shard.domain_filter));
    expect([...covered].sort()).toEqual([...domainTokens].sort());
  });

  it('the security project runs once as the matrix slice and once as the rest', () => {
    const slices = databaseShards
      .filter((shard) => shard.projects.includes('--project security'))
      .map((shard) => shard.security_slice)
      .sort();
    expect(slices).toEqual(['matrix', 'rest']);
  });

  it('the unit-db shards cover every domain and rest exactly once', () => {
    const unitDbShards = databaseShards.filter((shard) =>
      shard.projects.includes('--project unit-db'),
    );
    expect(unitDbShards.length).toBeGreaterThan(0);
    // A unit-db shard runs unit-db alone, and always under a filter: an empty one would run the
    // whole tier again.
    expect(unitDbShards.every((shard) => shard.projects.trim() === '--project unit-db')).toBe(true);
    expect(unitDbShards.every((shard) => tokens(shard.domain_filter).length > 0)).toBe(true);
    // The route-coverage completeness guard exempts exactly the `db-unit-db-*` ids (no routes).
    expect(unitDbShards.every((shard) => shard.id.startsWith('db-unit-db-'))).toBe(true);
    expect(
      databaseShards
        .filter((shard) => !shard.projects.includes('--project unit-db'))
        .every((shard) => !shard.id.startsWith('db-unit-db-')),
    ).toBe(true);
    expect(integrationWorkflow).toContain('db-unit-db-*) continue');
    const covered = unitDbShards.flatMap((shard) => tokens(shard.domain_filter));
    expect([...covered].sort()).toEqual([...domainTokens].sort());
  });

  it('performance runs in exactly one shard, and no shard splits by file count', () => {
    expect(
      databaseShards.filter((shard) => shard.projects.includes('--project performance')),
    ).toHaveLength(1);
    expect(databaseShards.every((shard) => !shard.projects.includes('--shard'))).toBe(true);
    expect(databaseShards.every((shard) => shard.id.startsWith('db-'))).toBe(true);
    expect(new Set(databaseShards.map((shard) => shard.id)).size).toBe(databaseShards.length);
  });

  // The cases above compare tokens; this one compares files. A suite in a folder no token's globs
  // reach runs locally (no filter) and in no CI shard, and nothing else notices.
  it('every database test file on disk is selected by exactly one shard', async () => {
    const unfiltered = await selectedFiles({ domainFilter: '', securitySlice: '' });
    const runs = new Map<string, string[]>();
    for (const shard of databaseShards) {
      const selected = await selectedFiles({
        domainFilter: shard.domain_filter,
        securitySlice: shard.security_slice,
      });
      for (const [, project] of shard.projects.matchAll(/--project ([\w-]+)/g)) {
        runs.set(project as string, [
          ...(runs.get(project as string) ?? []),
          ...(selected.get(project as string) ?? []),
        ]);
      }
    }
    expect([...runs.keys()].sort()).toEqual([
      'e2e',
      'integration',
      'performance',
      'security',
      'unit-db',
    ]);
    for (const [project, files] of runs) {
      expect(files.length, project).toBeGreaterThan(0);
      expect(files.sort(), project).toEqual(unfiltered.get(project));
    }
  });

  it('the application-role lane covers every domain and rest exactly once', () => {
    const job = prCi.slice(
      prCi.indexOf('\n  rls-application-role:'),
      prCi.indexOf('\n  build-verify:'),
    );
    const covered = [...job.matchAll(/^ {12}domains: ([\w,]+)$/gm)].flatMap((match) =>
      tokens(match[1] as string),
    );
    expect([...covered].sort()).toEqual([...domainTokens].sort());
    expect(job).toContain(`VITEST_DOMAIN_FILTER: \${{ matrix.domains }}`);
    expect(job).not.toContain('--shard=');
  });

  it('the nightly RLS parity canary runs every suite once, in parallel jobs', () => {
    const groups = [...rlsParity.matchAll(/^ {10}- group: ([\w-]+)\n((?: {12}.+\n)+)/gm)].map(
      (match) => match[2] as string,
    );
    const field = (group: string, key: string) =>
      // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp — test helper: key is a literal field name of the workflow
      group.match(new RegExp(`^ {12}${key}: (.+)$`, 'm'))?.[1] ?? '';
    const covered = groups
      .filter((group) => field(group, 'suite') === 'e2e-integration')
      .flatMap((group) => tokens(field(group, 'domains')));
    expect([...covered].sort()).toEqual([...domainTokens].sort());
    const slices = groups
      .filter((group) => field(group, 'suite') === 'security')
      .map((group) => field(group, 'security_slice'))
      .sort();
    expect(slices).toEqual(['matrix', 'rest']);
    const unitDb = groups.filter((group) => field(group, 'suite') === 'unit-db');
    const unitDbDomains = unitDb.flatMap((group) => tokens(field(group, 'domains')));
    expect([...unitDbDomains].sort()).toEqual([...domainTokens].sort());
    // The unit-db step must pass the filter on, or each unit-db job runs the whole tier.
    expect(rlsParity).toMatch(
      /if: matrix\.suite == 'unit-db'\n {8}env:\n {10}VITEST_DOMAIN_FILTER: /,
    );
    expect(rlsParity).toContain(`VITEST_DOMAIN_FILTER: \${{ matrix.domains }}`);
    expect(rlsParity).toContain(`VITEST_SECURITY_SLICE: \${{ matrix.security_slice }}`);
    expect(rlsParity).toMatch(/^ {6}fail-fast: false$/m);
  });

  it('every DB lane turns off Postgres durability on its Postgres service', () => {
    for (const workflow of [integrationWorkflow, prCi, rlsParity]) {
      const services = workflow.match(/image: postgres:/g)?.length ?? 0;
      expect(services).toBeGreaterThan(0);
      const tuned = workflow.split('uses: ./.github/actions/tune-ci-postgres').length - 1;
      expect(tuned).toBe(services);
    }
  });
});
