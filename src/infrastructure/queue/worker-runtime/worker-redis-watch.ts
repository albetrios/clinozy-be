import { randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  RedisLockUnavailableError,
  withRedisLock,
} from '@/infrastructure/cache/redis-lock.util.js';
import { getBullMQKeyPrefix } from '@/infrastructure/queue/connection.js';
import { TEN_SECONDS_MS } from '@/shared/constants/ttl.constants.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';

/** How long one rebuild may hold the lock. */
const WORKER_REDIS_REBUILD_LOCK_SECONDS = 120;

/** What one process watches: its queue Redis, its worker families and how it puts its crons back. */
export interface WorkerRedisWatchOptions {
  /** The Redis BullMQ runs on — the job schedulers live only there. */
  client: Pick<Redis, 'get' | 'set' | 'eval'>;
  /** The process's worker queue families; replicas with the same families share one rebuild. */
  families: readonly string[];
  /** Registers this process's schedules again; must be safe to run twice. */
  rebuildSchedules: () => Promise<void>;
}

/**
 * What one watch tick saw (for the log and the tests).
 *
 * @remarks
 * Notes: `rebuilt` — this process put the schedules back; `rebuilt_elsewhere` — a replica holds the
 * lock; `failed` — Redis did not answer or the rebuild failed (the next tick tries again).
 */
export type WorkerRedisWatchOutcome = 'intact' | 'rebuilt' | 'rebuilt_elsewhere' | 'failed';

/**
 * The marker and the rebuild lock of one family set.
 *
 * @remarks
 * Notes: keyed by the queue key prefix (environments can share one Redis) and by the families: each
 * process registers only the crons of its own families, so with one marker for all, the first
 * process to rebuild would hide the loss from the others.
 */
export function workerRedisWatchKeys(families: readonly string[]): {
  marker: string;
  rebuildLock: string;
} {
  const sortedFamilies = [...families].sort((left, right) => left.localeCompare(right));
  const scope = `${getBullMQKeyPrefix()}:worker-redis-watch:${sortedFamilies.join('+')}`;
  return { marker: `${scope}:marker`, rebuildLock: `${scope}:rebuild-lock` };
}

/**
 * One tick of the "Redis lost" watch: when the marker is gone (Redis came back empty or new),
 * registers this process's schedules again under one lock and writes a new marker.
 *
 * @remarks
 * - **Algorithm:** `GET` the marker; present → `intact`. Missing → the rebuild lock through
 *   `withRedisLock` (`SET NX EX`, released by its nonce-guarded compare-and-delete — never a
 *   replica's lock); holding it, run `rebuildSchedules`, then `SET` a fresh marker; not holding it →
 *   `rebuilt_elsewhere` (the holder writes the marker).
 * - **Failure modes:** a Redis error, or a failed rebuild, is logged and answers `failed`; the
 *   marker stays missing and the lock is released, so the next tick tries again. Never throws.
 * - **Side effects:** Redis keys; the schedules; `worker.redis_watch.*` logs.
 */
export async function runWorkerRedisWatchTick({
  client,
  families,
  rebuildSchedules,
}: WorkerRedisWatchOptions): Promise<WorkerRedisWatchOutcome> {
  const keys = workerRedisWatchKeys(families);
  try {
    if ((await client.get(keys.marker)) !== null) return 'intact';
    await withRedisLock({
      options: {
        key: keys.rebuildLock,
        ttlSeconds: WORKER_REDIS_REBUILD_LOCK_SECONDS,
        client,
      },
      fn: async () => {
        logger.warn({ families }, 'worker.redis_watch.rebuild_started');
        await rebuildSchedules();
        await client.set(keys.marker, randomUUID());
      },
    });
    logger.warn({ families }, 'worker.redis_watch.rebuilt');
    return 'rebuilt';
  } catch (error) {
    if (error instanceof RedisLockUnavailableError) return 'rebuilt_elsewhere';
    logger.warn({ error, families }, 'worker.redis_watch.failed');
    return 'failed';
  }
}

/**
 * Starts the "Redis lost" watch in this worker process. BullMQ's job schedulers live only in Redis:
 * after a flush or a new Redis no cron runs — outbox recovery, retention, day close, task rules —
 * until a worker restarts, and nothing says so.
 *
 * @remarks
 * - **Algorithm:** call it after the schedules are registered: it writes the marker when missing (a
 *   first boot is not a loss), then runs {@link runWorkerRedisWatchTick} every ten seconds; ticks
 *   never overlap.
 * - **Failure modes:** none — a failed first write is logged and the next tick rebuilds.
 * - **Side effects:** an unref'd timer, one Redis read every tick; a rebuild's writes.
 * - **Notes:** each process watches for itself — not a shared schedule, which Redis itself carries.
 *   `close()` clears the timer.
 */
export async function startWorkerRedisWatch(
  options: WorkerRedisWatchOptions,
): Promise<{ close: () => Promise<void> }> {
  try {
    await options.client.set(workerRedisWatchKeys(options.families).marker, randomUUID(), 'NX');
  } catch (error) {
    logger.warn({ error, families: options.families }, 'worker.redis_watch.failed');
  }
  let isRunning = false;
  const timer = setInterval(() => {
    if (isRunning) return;
    isRunning = true;
    void runWorkerRedisWatchTick(options).finally(() => {
      isRunning = false;
    });
  }, TEN_SECONDS_MS);
  timer.unref();
  return {
    close: async () => {
      clearInterval(timer);
    },
  };
}
