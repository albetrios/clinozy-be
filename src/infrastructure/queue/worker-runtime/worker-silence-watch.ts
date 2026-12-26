import { redisConnection } from '@/infrastructure/cache/redis.client.js';
import { captureMessage } from '@/infrastructure/observability/sentry/sentry.js';
import { WORKER_QUEUE_NAMES } from '@/infrastructure/queue/queue-catalog.js';
import {
  readWorkerQueueHeartbeats,
  type WorkerQueueHeartbeat,
} from '@/infrastructure/queue/worker-runtime/worker-queue-heartbeat.js';
import {
  MILLISECONDS_PER_MINUTE,
  WORKER_SILENCE_ALERT_AFTER_MILLISECONDS,
  WORKER_SILENCE_ALERT_REPEAT_SECONDS,
} from '@/shared/constants/ttl.constants.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import { serverNow } from '@/shared/utils/infrastructure/server-clock.util.js';

/** How often the API reads the worker's heartbeats. */
const SILENCE_CHECK_INTERVAL_MS = MILLISECONDS_PER_MINUTE;

const SILENCE_ALERT_MARKER_KEY_PREFIX = 'worker:silence:alerted:';

/** Names the outage of a worker with no heartbeat left: none was written, or the last one expired. */
const NO_HEARTBEAT = 'none';

/** The newest job completion on any queue, or `null` when no queue has a readable heartbeat. */
function findLatestHeartbeat(heartbeats: readonly WorkerQueueHeartbeat[]): string | null {
  let latest: string | null = null;
  for (const { last_job_at } of heartbeats) {
    if (last_job_at === null || !Number.isFinite(Date.parse(last_job_at))) continue;
    if (latest === null || Date.parse(last_job_at) > Date.parse(latest)) latest = last_job_at;
  }
  return latest;
}

/**
 * Raises an alert when no worker has finished a job for
 * {@link WORKER_SILENCE_ALERT_AFTER_MILLISECONDS} — the silence watch's one step.
 *
 * @remarks
 * - **Algorithm:** takes the newest queue heartbeat of every worker queue. Scheduled sweeps complete
 *   a job at least every five minutes on a healthy worker, so an idle clinic is never silent. The
 *   silence is counted from that heartbeat or from `watchStartedAt`, whichever is later, so an API
 *   that boots beside a worker still starting does not alert. One API replica alerts per outage: a
 *   `SET NX` marker named after the last heartbeat holds the others back and lets the alert repeat
 *   once its {@link WORKER_SILENCE_ALERT_REPEAT_SECONDS} pass.
 * - **Failure modes:** never throws. An unreadable Redis says nothing about the worker (`/readyz`
 *   reports Redis itself), so it is logged as `worker.silence.check_failed` and raises no alert.
 * - **Side effects:** one `MGET`; past the limit, a `SET NX`, an error log and a Sentry error
 *   (`worker.stopped`), its fingerprint the outage, so a later outage is a new issue that notifies
 *   again instead of joining an old open one.
 * - **Notes:** runs in the API. The worker cannot report its own absence: its queue-depth and DLQ
 *   alerts are jobs, and stop with it. With split worker services it alerts when all of them stop.
 */
export async function checkWorkerSilence({
  watchStartedAt,
  nowMilliseconds = serverNow(),
}: {
  watchStartedAt: number;
  nowMilliseconds?: number | undefined;
}): Promise<void> {
  try {
    const lastJobAt = findLatestHeartbeat(await readWorkerQueueHeartbeats(WORKER_QUEUE_NAMES));
    const silentSince =
      lastJobAt === null ? watchStartedAt : Math.max(Date.parse(lastJobAt), watchStartedAt);
    if (nowMilliseconds - silentSince < WORKER_SILENCE_ALERT_AFTER_MILLISECONDS) return;

    const outage = lastJobAt ?? NO_HEARTBEAT;
    const claimed = await redisConnection.set(
      `${SILENCE_ALERT_MARKER_KEY_PREFIX}${outage}`,
      '1',
      'EX',
      WORKER_SILENCE_ALERT_REPEAT_SECONDS,
      'NX',
    );
    if (claimed !== 'OK') return;

    const extra = {
      lastJobAt,
      alertAfterMilliseconds: WORKER_SILENCE_ALERT_AFTER_MILLISECONDS,
    };
    logger.error(extra, 'worker.stopped');
    captureMessage({
      message: 'worker.stopped',
      options: { level: 'error', extra, fingerprint: ['worker.stopped', outage] },
    });
  } catch (error) {
    logger.warn({ error }, 'worker.silence.check_failed');
  }
}

/**
 * Starts the worker silence watch in the API process: one {@link checkWorkerSilence} a minute.
 *
 * @remarks
 * - **Algorithm:** remembers when the watch started, then an unref'd interval.
 * - **Failure modes:** none — each check logs its own failure.
 * - **Side effects:** a timer; one Redis `MGET` a minute.
 * - **Notes:** started after the clock watch, so `serverNow` is anchored. `close()` clears the timer.
 */
export function startWorkerSilenceWatch(): { close: () => void } {
  const watchStartedAt = serverNow();
  const timer = setInterval(() => {
    void checkWorkerSilence({ watchStartedAt });
  }, SILENCE_CHECK_INTERVAL_MS);
  timer.unref();
  return { close: () => clearInterval(timer) };
}
