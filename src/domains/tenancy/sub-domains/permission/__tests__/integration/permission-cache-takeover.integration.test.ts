import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { connectRedis, redisConnection } from '@/infrastructure/cache/redis.client.js';
import {
  getCachedPermissions,
  invalidateOrganizationPermissions,
  withPermissionCacheRecomputeLock,
} from '@/domains/tenancy/sub-domains/permission/permission-cache.service.js';

const pause = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/** Well under the ~13 s a waiter polled for before it took over. */
const SOON_MS = 3_000;

describe('permission cache: a role is saved while a permission check is being computed', () => {
  let userId: string;
  let organizationId: string;

  beforeAll(async () => {
    await connectRedis();
  });

  beforeEach(() => {
    userId = `takeover-user-${randomUUID()}`;
    organizationId = `takeover-organization-${randomUUID()}`;
  });

  afterEach(async () => {
    await redisConnection.del(
      `perm:0:${userId}:${organizationId}`,
      `perm:1:${userId}:${organizationId}`,
      `perm:lock:${userId}:${organizationId}`,
      `perm:org:${organizationId}:v`,
    );
  });

  it('answers the waiting checks at once, with what was read after the save', async () => {
    let stored = ['payment:read', 'payment:delete'];
    let recomputes = 0;
    const check = (computeMs: number) =>
      withPermissionCacheRecomputeLock({
        userId,
        organizationId,
        recompute: async () => {
          recomputes += 1;
          const read = [...stored];
          await pause(computeMs);
          return read;
        },
      });

    const holder = check(300);
    await pause(50);
    const startedAt = performance.now();
    const waiters = Array.from({ length: 5 }, () => check(20));
    await pause(50);
    // Someone takes "Payments › Delete" away while the first check still computes the old list.
    stored = ['payment:read'];
    await invalidateOrganizationPermissions(organizationId);

    const answers = await Promise.all(waiters);
    expect(performance.now() - startedAt).toBeLessThan(SOON_MS);
    for (const answer of answers) expect(answer).toEqual(['payment:read']);
    await holder;
    // One waiter took the lock over and the others read what it cached: no stampede.
    expect(recomputes).toBe(2);
    expect(await getCachedPermissions({ userId, organizationId })).toEqual(['payment:read']);
  });

  it('takes over from a holder whose computation failed', async () => {
    const failing = withPermissionCacheRecomputeLock({
      userId,
      organizationId,
      recompute: async () => {
        await pause(150);
        throw new Error('database unavailable');
      },
    });
    const failure = expect(failing).rejects.toThrow('database unavailable');
    await pause(30);
    const startedAt = performance.now();
    const answer = await withPermissionCacheRecomputeLock({
      userId,
      organizationId,
      recompute: async () => ['payment:read'],
    });
    await failure;
    expect(answer).toEqual(['payment:read']);
    expect(performance.now() - startedAt).toBeLessThan(SOON_MS);
  });
});
