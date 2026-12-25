import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  checkWorkerClock,
  measurePostgresClock,
} from '@/infrastructure/queue/worker-runtime/worker-clock-watch.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import {
  resetServerClockForTests,
  serverNow,
} from '@/shared/utils/infrastructure/server-clock.util.js';

const POSTGRES_TIME = Date.parse('2026-12-19T10:00:00.000Z');

/** A reading of Postgres's clock with the machine clock `skewMilliseconds` ahead of it. */
const measurementWith = (skewMilliseconds: number) => async () => ({
  skewMilliseconds,
  postgresMilliseconds: POSTGRES_TIME,
  monotonicMilliseconds: performance.now(),
  roundTripMilliseconds: 20,
});

describe('the worker clock watch', () => {
  const warn = vi.spyOn(logger, 'warn');

  beforeEach(() => {
    warn.mockReset().mockImplementation(() => undefined);
  });

  afterEach(() => {
    resetServerClockForTests();
  });

  it('measures from the sample with the shortest round trip (the least error)', async () => {
    // Three samples: round trips of 400 ms, 20 ms and 200 ms; Postgres's clock is 3 s behind.
    const times = [0, 400, 1_000, 1_020, 2_000, 2_200];
    const postgresTimes = [200 - 3_000, 1_010 - 3_000 + 7, 2_100 - 3_000];
    const wallTimes = [...times];
    const measurement = await measurePostgresClock({
      wallNow: () => wallTimes.shift() ?? 0,
      monotonicNow: () => times.shift() ?? 0,
      readPostgres: async () => postgresTimes.shift() ?? 0,
    });

    // The 20 ms sample: midpoint 1 010 − (1 010 − 3 000 + 7) = 2 993.
    expect(measurement).toEqual({
      skewMilliseconds: 2_993,
      postgresMilliseconds: 1_010 - 3_000 + 7,
      monotonicMilliseconds: 1_010,
      roundTripMilliseconds: 20,
    });
  });

  it('refuses a read that returned no time', async () => {
    await expect(measurePostgresClock({ readPostgres: async () => Number.NaN })).rejects.toThrow(
      'postgres clock read returned no time',
    );
  });

  it("anchors the server clock to Postgres's time; a failed read keeps the anchor", async () => {
    await checkWorkerClock({ measure: measurementWith(3_100) });
    expect(Math.abs(serverNow() - POSTGRES_TIME)).toBeLessThan(1_000);

    await expect(
      checkWorkerClock({
        measure: async () => {
          throw new Error('down');
        },
      }),
    ).resolves.toBeUndefined();

    expect(Math.abs(serverNow() - POSTGRES_TIME)).toBeLessThan(1_000);
    expect(warn).toHaveBeenCalledWith(expect.anything(), 'worker.clock.check_failed');
  });

  it('keeps a good anchor when a reading was slow, and takes a slow one when there is none', async () => {
    const slow = (postgresMilliseconds: number) => async () => ({
      ...(await measurementWith(0)()),
      postgresMilliseconds,
      roundTripMilliseconds: 5_000,
    });
    await checkWorkerClock({ measure: slow(POSTGRES_TIME) });
    expect(Math.abs(serverNow() - POSTGRES_TIME)).toBeLessThan(1_000);

    await checkWorkerClock({ measure: slow(POSTGRES_TIME + 60_000) });
    expect(Math.abs(serverNow() - POSTGRES_TIME)).toBeLessThan(1_000);
  });

  it('warns about a drifted clock at most once an hour, and never within two seconds', async () => {
    let monotonic = 10 * 60 * 60_000;
    const skewWarnings = () =>
      warn.mock.calls.filter((call) => call[1] === 'worker.clock.skew').length;
    const check = (skewMilliseconds: number) =>
      checkWorkerClock({
        measure: measurementWith(skewMilliseconds),
        monotonicNow: () => monotonic,
      });

    await check(2_000);
    expect(skewWarnings()).toBe(0);
    await check(3_100);
    monotonic += 59 * 60_000;
    await check(-3_100);
    expect(skewWarnings()).toBe(1);
    monotonic += 60_000;
    await check(-3_100);
    expect(skewWarnings()).toBe(2);
  });
});
