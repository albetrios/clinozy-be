import { sql as drizzleSql } from 'drizzle-orm';
import { database } from '@/infrastructure/database/connection.js';
import {
  MILLISECONDS_PER_HOUR,
  MILLISECONDS_PER_MINUTE,
} from '@/shared/constants/ttl.constants.js';
import { logger } from '@/shared/utils/infrastructure/logger.util.js';
import {
  anchorServerClock,
  isServerClockAnchored,
} from '@/shared/utils/infrastructure/server-clock.util.js';

/** How often each process reads Postgres's clock. */
const CLOCK_CHECK_INTERVAL_MS = MILLISECONDS_PER_MINUTE;

/** A machine clock further than this from Postgres's is logged. */
const CLOCK_SKEW_WARN_MS = 2_000;

/** A drifted clock is anchored, so its warning is logged at most once an hour, not every minute. */
const CLOCK_SKEW_WARN_EVERY_MS = MILLISECONDS_PER_HOUR;

/**
 * A reading that took longer than this never replaces an anchor: its error can be half its round trip,
 * while the monotonic clock drifts by milliseconds until the next reading.
 */
const CLOCK_MAX_ROUND_TRIP_MS = 1_000;

/** Clock samples per reading; the one with the shortest round trip is kept (the least error). */
const CLOCK_SAMPLES_PER_READING = 3;

/**
 * One measurement of Postgres's clock: Postgres's time, the monotonic time of the same instant, the
 * machine clock's gap and the round trip it was read in.
 *
 * @remarks
 * Notes: the instant is the midpoint of the read's round trip (Cristian's algorithm); the error is at
 * most half `roundTripMilliseconds`.
 */
export interface PostgresClockMeasurement {
  /** This machine's clock minus Postgres's. */
  skewMilliseconds: number;
  postgresMilliseconds: number;
  monotonicMilliseconds: number;
  roundTripMilliseconds: number;
}

let lastWarnedMonotonicMilliseconds: number | null = null;

/** Postgres's clock now, in milliseconds since the epoch — one short query on the shared pool. */
async function readPostgresMilliseconds(): Promise<number> {
  const result = await database.execute<{ now_milliseconds: string }>(
    drizzleSql`select (extract(epoch from clock_timestamp()) * 1000)::bigint::text as now_milliseconds`,
  );
  return Number(result.rows[0]?.now_milliseconds);
}

/**
 * Reads Postgres's clock the way NTP's client does (Cristian's algorithm), Postgres being the one
 * time authority: {@link CLOCK_SAMPLES_PER_READING} samples, the shortest round trip kept.
 *
 * @remarks
 * - **Algorithm:** per sample, the machine clock (`wallNow`) and the monotonic clock
 *   (`monotonicNow`) before and after one read of `clock_timestamp()` (the readiness probe's way —
 *   no tenant data, no context); the sample's instant is the midpoint, its error at most half the
 *   round trip, so a slow or queued read never sets the anchor.
 * - **Failure modes:** a database error, or a read with no time, propagates.
 * - **Side effects:** three short queries.
 * - **Notes:** reads the machine and monotonic clocks, never `serverNow` — it measures the gap.
 */
export async function measurePostgresClock({
  wallNow = () => Date.now(),
  monotonicNow = () => performance.now(),
  readPostgres = readPostgresMilliseconds,
}: {
  wallNow?: () => number;
  monotonicNow?: () => number;
  readPostgres?: () => Promise<number>;
} = {}): Promise<PostgresClockMeasurement> {
  const samples: PostgresClockMeasurement[] = [];
  while (samples.length < CLOCK_SAMPLES_PER_READING) {
    const wallBefore = wallNow();
    const monotonicBefore = monotonicNow();
    const postgresMilliseconds = await readPostgres();
    const monotonicAfter = monotonicNow();
    const wallAfter = wallNow();
    if (!Number.isFinite(postgresMilliseconds)) {
      throw new Error('postgres clock read returned no time');
    }
    samples.push({
      skewMilliseconds: Math.round((wallBefore + wallAfter) / 2 - postgresMilliseconds),
      postgresMilliseconds,
      monotonicMilliseconds: (monotonicBefore + monotonicAfter) / 2,
      roundTripMilliseconds: monotonicAfter - monotonicBefore,
    });
  }
  // The loop above always leaves at least one sample.
  return samples.reduce(
    (best, sample) => (sample.roundTripMilliseconds < best.roundTripMilliseconds ? sample : best),
    samples[0] as PostgresClockMeasurement,
  );
}

/**
 * Reads the clock once and anchors this process's `serverNow` to it — the clock watch's one step.
 *
 * @remarks
 * - **Algorithm:** {@link measurePostgresClock}; anchors `serverNow` to Postgres's time at the
 *   monotonic instant (`anchorServerClock` — from then on the machine's wall clock reaches no time
 *   decision); logs `worker.clock.skew` (warn, at most once an hour) when the machine clock is over
 *   {@link CLOCK_SKEW_WARN_MS} off.
 * - **Failure modes:** a reading slower than {@link CLOCK_MAX_ROUND_TRIP_MS} keeps the last good
 *   anchor; a failed read keeps it too and is logged
 *   (`worker.clock.check_failed`); never throws.
 * - **Side effects:** the anchor; the log.
 */
export async function checkWorkerClock({
  measure = () => measurePostgresClock(),
  monotonicNow = () => performance.now(),
}: {
  measure?: () => Promise<PostgresClockMeasurement>;
  monotonicNow?: () => number;
} = {}): Promise<void> {
  try {
    const measurement = await measure();
    if (measurement.roundTripMilliseconds > CLOCK_MAX_ROUND_TRIP_MS && isServerClockAnchored()) {
      return;
    }
    anchorServerClock(measurement);
    if (Math.abs(measurement.skewMilliseconds) <= CLOCK_SKEW_WARN_MS) return;
    const checkedMonotonicMilliseconds = monotonicNow();
    if (
      lastWarnedMonotonicMilliseconds !== null &&
      checkedMonotonicMilliseconds - lastWarnedMonotonicMilliseconds < CLOCK_SKEW_WARN_EVERY_MS
    ) {
      return;
    }
    lastWarnedMonotonicMilliseconds = checkedMonotonicMilliseconds;
    logger.warn(
      {
        skewMilliseconds: measurement.skewMilliseconds,
        warnAboveMilliseconds: CLOCK_SKEW_WARN_MS,
        roundTripMilliseconds: Math.round(measurement.roundTripMilliseconds),
      },
      'worker.clock.skew',
    );
  } catch (error) {
    logger.warn({ error }, 'worker.clock.check_failed');
  }
}

/**
 * Starts the clock watch in this process — every worker process and the API: one reading now, then
 * one every minute. Each process anchors its own clock, not a shared schedule.
 *
 * @remarks
 * - **Algorithm:** awaits the first {@link checkWorkerClock} (so no time is written before the clock
 *   is anchored), then an unref'd interval.
 * - **Failure modes:** none — each check logs its own failure.
 * - **Side effects:** a timer; three short queries a minute.
 * - **Notes:** `close()` clears the timer (the shutdown drains it like a worker handle).
 */
export async function startWorkerClockWatch(): Promise<{ close: () => Promise<void> }> {
  await checkWorkerClock();
  const timer = setInterval(() => {
    void checkWorkerClock();
  }, CLOCK_CHECK_INTERVAL_MS);
  timer.unref();
  return {
    close: async () => {
      clearInterval(timer);
    },
  };
}
