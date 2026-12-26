import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WORKER_QUEUE_NAMES } from '@/infrastructure/queue/queue-catalog.js';
import {
  checkWorkerSilence,
  startWorkerSilenceWatch,
} from '@/infrastructure/queue/worker-runtime/worker-silence-watch.js';
import {
  WORKER_SILENCE_ALERT_AFTER_MILLISECONDS,
  WORKER_SILENCE_ALERT_REPEAT_SECONDS,
} from '@/shared/constants/ttl.constants.js';

const { mget, set, captureMessage } = vi.hoisted(() => ({
  mget: vi.fn(),
  set: vi.fn(),
  captureMessage: vi.fn(),
}));
vi.mock('@/infrastructure/cache/redis.client.js', () => ({ redisConnection: { mget, set } }));
vi.mock('@/infrastructure/observability/sentry/sentry.js', () => ({ captureMessage }));

const NOW = Date.parse('2026-12-01T12:00:00.000Z');
const LONG_AGO = NOW - 100 * WORKER_SILENCE_ALERT_AFTER_MILLISECONDS;

/** Every queue's heartbeat missing, except the ones given (milliseconds before {@link NOW}). */
function heartbeats(...agesMilliseconds: number[]): Array<string | null> {
  return WORKER_QUEUE_NAMES.map((_, index) => {
    const age = agesMilliseconds.at(index);
    return age === undefined || index >= agesMilliseconds.length
      ? null
      : new Date(NOW - age).toISOString();
  });
}

describe('checkWorkerSilence', () => {
  beforeEach(() => {
    mget.mockReset();
    set.mockReset().mockResolvedValue('OK');
    captureMessage.mockReset();
  });

  it('stays quiet while any one queue finished a job inside the limit', async () => {
    mget.mockResolvedValue(
      heartbeats(
        10 * WORKER_SILENCE_ALERT_AFTER_MILLISECONDS,
        WORKER_SILENCE_ALERT_AFTER_MILLISECONDS - 1,
      ),
    );
    await checkWorkerSilence({ watchStartedAt: LONG_AGO, nowMilliseconds: NOW });
    expect(set).not.toHaveBeenCalled();
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('alerts at error level when every heartbeat is past the limit, grouped by the outage', async () => {
    const newest = WORKER_SILENCE_ALERT_AFTER_MILLISECONDS;
    const lastJobAt = new Date(NOW - newest).toISOString();
    mget.mockResolvedValue(heartbeats(newest + 60_000, newest));
    await checkWorkerSilence({ watchStartedAt: LONG_AGO, nowMilliseconds: NOW });

    expect(set).toHaveBeenCalledWith(
      `worker:silence:alerted:${lastJobAt}`,
      '1',
      'EX',
      WORKER_SILENCE_ALERT_REPEAT_SECONDS,
      'NX',
    );
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith({
      message: 'worker.stopped',
      options: {
        level: 'error',
        extra: { lastJobAt, alertAfterMilliseconds: WORKER_SILENCE_ALERT_AFTER_MILLISECONDS },
        fingerprint: ['worker.stopped', lastJobAt],
      },
    });
  });

  it('alerts when no heartbeat is left at all (never started, or stopped for over a day)', async () => {
    mget.mockResolvedValue(heartbeats());
    await checkWorkerSilence({ watchStartedAt: LONG_AGO, nowMilliseconds: NOW });
    expect(captureMessage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        options: expect.objectContaining({ fingerprint: ['worker.stopped', 'none'] }),
      }),
    );
  });

  it('gives a worker that boots with the API the whole limit first', async () => {
    mget.mockResolvedValue(heartbeats(10 * WORKER_SILENCE_ALERT_AFTER_MILLISECONDS));
    await checkWorkerSilence({
      watchStartedAt: NOW - WORKER_SILENCE_ALERT_AFTER_MILLISECONDS + 1,
      nowMilliseconds: NOW,
    });
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('leaves the alert to the replica that claimed the outage', async () => {
    mget.mockResolvedValue(heartbeats());
    set.mockResolvedValue(null);
    await checkWorkerSilence({ watchStartedAt: LONG_AGO, nowMilliseconds: NOW });
    expect(captureMessage).not.toHaveBeenCalled();
  });

  it('does not blame the worker when Redis cannot be read', async () => {
    mget.mockRejectedValue(new Error('Connection is closed.'));
    await expect(
      checkWorkerSilence({ watchStartedAt: LONG_AGO, nowMilliseconds: NOW }),
    ).resolves.toBeUndefined();
    expect(captureMessage).not.toHaveBeenCalled();
  });
});

describe('startWorkerSilenceWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mget.mockReset().mockResolvedValue(heartbeats());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('checks once a minute until closed', async () => {
    const watch = startWorkerSilenceWatch();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(mget).toHaveBeenCalledTimes(2);
    watch.close();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mget).toHaveBeenCalledTimes(2);
  });
});
