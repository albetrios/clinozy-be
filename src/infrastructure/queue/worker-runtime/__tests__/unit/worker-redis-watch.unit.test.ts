import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  runWorkerRedisWatchTick,
  startWorkerRedisWatch,
  workerRedisWatchKeys,
} from '@/infrastructure/queue/worker-runtime/worker-redis-watch.js';

const FAMILIES = ['mail', 'retention'];
const KEYS = workerRedisWatchKeys(FAMILIES);

/** A tiny in-memory Redis with the commands the watch and its lock (`withRedisLock`) use. */
function fakeRedis() {
  const store = new Map<string, string>();
  const state = { isDown: false };
  const answer = <TValue>(work: () => TValue): Promise<TValue> =>
    state.isDown ? Promise.reject(new Error('connection refused')) : Promise.resolve(work());
  const client = {
    get: vi.fn((key: string) => answer(() => store.get(key) ?? null)),
    set: vi.fn((key: string, value: string, ...flags: (string | number)[]) =>
      answer(() => {
        if (flags.includes('NX') && store.has(key)) return null;
        store.set(key, value);
        return 'OK';
      }),
    ),
    // `withRedisLock`'s compare-and-delete release: deletes the key only while it holds our nonce.
    eval: vi.fn((_script: string, _keyCount: number, key: string, nonce: string) =>
      answer(() => {
        if (store.get(key) !== nonce) return 0;
        store.delete(key);
        return 1;
      }),
    ),
  };
  return { store, state, client: client as never };
}

/**
 * The "Redis lost" watch: each worker process registers its schedules again under one lock when
 * Redis comes back empty or new, and does nothing while Redis is intact or unreachable.
 */
describe('the worker Redis watch', () => {
  const rebuildSchedules = vi.fn(async () => {});

  beforeEach(() => {
    rebuildSchedules.mockReset().mockResolvedValue(undefined);
  });

  it('does nothing while the marker is there', async () => {
    const { store, client } = fakeRedis();
    store.set(KEYS.marker, 'marker');

    expect(await runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules })).toBe(
      'intact',
    );
    expect(rebuildSchedules).not.toHaveBeenCalled();
  });

  it('rebuilds once under the lock when Redis came back empty, then writes a fresh marker', async () => {
    const { store, client } = fakeRedis();
    const tick = () => runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules });

    expect(await tick()).toBe('rebuilt');
    expect(store.has(KEYS.marker)).toBe(true);
    expect(store.has(KEYS.rebuildLock)).toBe(false);
    // The next tick sees the marker: nothing again.
    expect(await tick()).toBe('intact');
    expect(rebuildSchedules).toHaveBeenCalledTimes(1);
  });

  it('leaves the rebuild to the replica holding the lock', async () => {
    const { store, client } = fakeRedis();
    store.set(KEYS.rebuildLock, 'another-process');

    expect(await runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules })).toBe(
      'rebuilt_elsewhere',
    );
    expect(rebuildSchedules).not.toHaveBeenCalled();
  });

  it('does not hide the loss from a process that runs other families', async () => {
    const { client } = fakeRedis();
    const rebuildOther = vi.fn(async () => {});

    await runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules });
    expect(
      await runWorkerRedisWatchTick({
        client,
        families: ['stripe'],
        rebuildSchedules: rebuildOther,
      }),
    ).toBe('rebuilt');
    expect(rebuildOther).toHaveBeenCalledTimes(1);
    // The same families in another order are the same process kind.
    expect(workerRedisWatchKeys(['retention', 'mail'])).toEqual(KEYS);
  });

  it('a failed rebuild writes no marker and frees the lock, so the next tick tries again', async () => {
    const { store, client } = fakeRedis();
    rebuildSchedules.mockRejectedValueOnce(new Error('queue down'));
    const tick = () => runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules });

    expect(await tick()).toBe('failed');
    expect(store.size).toBe(0);
    expect(await tick()).toBe('rebuilt');
  });

  it('never deletes a lock a replica took after ours lapsed', async () => {
    const { store, client } = fakeRedis();
    rebuildSchedules.mockImplementationOnce(async () => {
      store.set(KEYS.rebuildLock, 'another-process');
    });

    await runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules });
    expect(store.get(KEYS.rebuildLock)).toBe('another-process');
  });

  it('waits while Redis does not answer', async () => {
    const { state, client } = fakeRedis();
    state.isDown = true;

    expect(await runWorkerRedisWatchTick({ client, families: FAMILIES, rebuildSchedules })).toBe(
      'failed',
    );
    expect(rebuildSchedules).not.toHaveBeenCalled();
  });

  it('marks a first boot without a rebuild, then rebuilds within ten seconds of a flush', async () => {
    vi.useFakeTimers();
    try {
      const { store, client } = fakeRedis();
      const watch = await startWorkerRedisWatch({ client, families: FAMILIES, rebuildSchedules });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(rebuildSchedules).not.toHaveBeenCalled();

      store.clear();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(rebuildSchedules).toHaveBeenCalledTimes(1);

      await watch.close();
      store.clear();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(rebuildSchedules).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
