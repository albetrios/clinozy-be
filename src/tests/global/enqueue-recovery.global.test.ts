/**
 * Policy: every enqueued job has a recovery path (queue-and-worker-rules.md §4.5–4.6).
 *
 * An enqueue runs after its commit and fails fast while Redis is unreachable or full, so the work
 * can be left with no job. Every producer is therefore listed here with how its lost job comes back:
 * a scheduled sweep that re-adds it from the Postgres row that holds the work (the row
 * is the outbox), or the documented reason it is not recovered (dropped by design, the next request
 * adds it again).
 *
 * Two registries, both kept honest in both directions:
 * - **Producer files** — every non-test file that adds to a BullMQ queue it owns
 *   (`queue.add(…)` / `getXQueue().addBulk(…)`).
 * - **Job names** — every `export const <X>_JOB_NAME = '…'` that is not itself a scheduled job
 *   (a scheduled job's recovery is its schedule): a job
 *   kind that shares a queue gets its own line.
 *
 * A `sweep` must name a job `getScheduledJobs()` registers.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getScheduledJobs } from '@/infrastructure/queue/scheduler.js';

const PROJECT_ROOT = process.cwd();
const SOURCE_ROOT = join(PROJECT_ROOT, 'src');

/** How a lost job comes back: a scheduled job that re-adds it, or why it is not recovered. */
type Recovery = { sweep: string } | { reason: string };

/** Producer file → its recovery. */
const PRODUCER_RECOVERY: Readonly<Record<string, Recovery>> = {
  'src/infrastructure/mail/queues/mail.queue.ts': { sweep: 're-enqueue-stale-pending-mail' },
  'src/infrastructure/queue/dlq/dead-letter.ts': {
    reason:
      'the Redis `<queue>-dlq` mirror of a dead letter: `audit.dead_letter_jobs` is written first and stays the record',
  },
  'src/infrastructure/queue/dlq/dlq-replay.util.ts': { sweep: 'auto-retry-dead-letter-jobs' },
  'src/domains/user/sub-domains/user-data-export/queues/user-data-export.queue.ts': {
    sweep: 'reclaim-pending-user-data-exports',
  },
  'src/domains/notify/sub-domains/webhook/webhook-delivery/queues/webhook-delivery.queue.ts': {
    sweep: 're-enqueue-stale-pending-webhook-deliveries',
  },
  'src/domains/notify/sub-domains/notification/queues/notification.queue.ts': {
    reason: 'a notification whose dispatch fails is dropped by design (workers-and-events.md)',
  },
  'src/domains/billing/sub-domains/stripe-webhook/queues/stripe-webhook.queue.ts': {
    sweep: 'reclaim-failed-stripe-webhook-events',
  },
  'src/domains/billing/sub-domains/subscription/queues/subscription-seat-sync.queue.ts': {
    sweep: 'reconcile-subscription-seats',
  },
  'src/domains/app/sub-domains/patients/patient-images/queues/patient-image-thumbnail.queue.ts': {
    sweep: 'reconcile-patient-image-thumbnails',
  },
  'src/domains/app/sub-domains/tasks/queues/task-rules.queue.ts': {
    sweep: 'find-organizations-for-task-rules',
  },
  'src/domains/app/sub-domains/billing/day-closes/queues/day-close-auto-close.queue.ts': {
    sweep: 'find-days-to-auto-close',
  },
};

/** Job name (not itself scheduled) → its recovery. */
const JOB_NAME_RECOVERY: Readonly<Record<string, Recovery>> = {
  'sync-patient-image-thumbnail': { sweep: 'reconcile-patient-image-thumbnails' },
};

/** Every non-test TypeScript file under `src/`. */
function collectSourceFiles(directory: string, accumulator: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const fullPath = join(directory, entry);
    if (statSync(fullPath).isDirectory()) {
      if (entry === '__tests__' || entry === 'tests') continue;
      collectSourceFiles(fullPath, accumulator);
      continue;
    }
    if (entry.endsWith('.ts') && !entry.endsWith('.test.ts')) {
      accumulator.push(relative(PROJECT_ROOT, fullPath));
    }
  }
  return accumulator;
}

const SOURCE_FILES = collectSourceFiles(SOURCE_ROOT).map((filePath) => ({
  filePath,
  source: readFileSync(join(PROJECT_ROOT, filePath), 'utf8'),
}));

/** A call that adds to a BullMQ queue: `queue.add(`, `getXQueue().add(`, `….addBulk(`. */
const QUEUE_ADD = /\b\w*[qQ]ueue\w*(\(\))?\.add(Bulk)?\(/;

/** `export const <X>_JOB_NAME = '<value>'` (the value may sit on the next line). */
const JOB_NAME_CONSTANT = /export const [A-Z_]+_JOB_NAME =\s*'([^']+)'/g;

function sweepsOf(registry: Readonly<Record<string, Recovery>>): string[] {
  return Object.values(registry).flatMap((recovery) =>
    'sweep' in recovery ? [recovery.sweep] : [],
  );
}

describe('Global: every enqueued job has a recovery path', () => {
  const scheduledJobNames = new Set(getScheduledJobs().map((job) => job.jobName));
  const definedJobNames = new Set(
    SOURCE_FILES.flatMap(({ source }) =>
      [...source.matchAll(JOB_NAME_CONSTANT)].map((match) => match[1]!),
    ),
  );

  it('lists every producer file with its recovery, and only producer files', () => {
    const producers = SOURCE_FILES.filter(({ source }) => QUEUE_ADD.test(source))
      .map(({ filePath }) => filePath)
      .sort();
    expect(producers).toEqual(Object.keys(PRODUCER_RECOVERY).sort());
  });

  it('lists every job name that is not itself scheduled with its recovery', () => {
    const unlisted = [...definedJobNames].filter(
      (jobName) => !(scheduledJobNames.has(jobName) || jobName in JOB_NAME_RECOVERY),
    );
    expect(unlisted).toEqual([]);
  });

  it('lists only job names the code still defines (the list stays honest)', () => {
    const stale = Object.keys(JOB_NAME_RECOVERY).filter((jobName) => !definedJobNames.has(jobName));
    expect(stale).toEqual([]);
  });

  it('names only sweeps the scheduler registers', () => {
    const unscheduled = [...sweepsOf(PRODUCER_RECOVERY), ...sweepsOf(JOB_NAME_RECOVERY)].filter(
      (sweep) => !scheduledJobNames.has(sweep),
    );
    expect(unscheduled).toEqual([]);
  });

  it('gives every documented reason in words', () => {
    const empty = Object.entries({ ...PRODUCER_RECOVERY, ...JOB_NAME_RECOVERY })
      .filter(([, recovery]) => 'reason' in recovery && recovery.reason.trim().length < 20)
      .map(([key]) => key);
    expect(empty).toEqual([]);
  });
});
