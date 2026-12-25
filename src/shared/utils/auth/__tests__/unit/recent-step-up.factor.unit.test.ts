import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Redis } from 'ioredis';
import {
  recordRecentStepUp,
  hasRecentStepUp,
  findRecentStepUpFactor,
  isStrongStepUpFactor,
} from '@/shared/utils/auth/recent-step-up.util.js';

/**
 * Factor gating (item #8): the step-up sentinel stores the factor that opened the window so a
 * bootstrap `email_code` step-up (a passwordless-no-MFA account enrolling its first factor) can
 * ENROLL but never satisfy the strong gate on destructive credential/session mutations.
 */
describe('recent-step-up util — factor gating', () => {
  let store: Map<string, string>;
  const mockRedis = {
    set: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    get: vi.fn(async (key: string) => store.get(key) ?? null),
  } as unknown as Redis;

  beforeEach(() => {
    store = new Map();
    vi.clearAllMocks();
  });

  it.each(['password', 'mfa'] as const)(
    'a %s step-up satisfies both the normal and the strong gate',
    async (factor) => {
      await recordRecentStepUp({
        redis: mockRedis,
        userPublicId: 'u',
        sessionPublicId: 's',
        factor,
      });
      await expect(
        hasRecentStepUp({ redis: mockRedis, userPublicId: 'u', sessionPublicId: 's' }),
      ).resolves.toBe(true);
      expect(
        isStrongStepUpFactor(
          await findRecentStepUpFactor({
            redis: mockRedis,
            userPublicId: 'u',
            sessionPublicId: 's',
          }),
        ),
      ).toBe(true);
    },
  );

  it.each(['email_code', 'provisional_mfa'] as const)(
    'a %s step-up satisfies the normal (enroll) gate but NOT the strong gate',
    async (factor) => {
      await recordRecentStepUp({
        redis: mockRedis,
        userPublicId: 'u',
        sessionPublicId: 's',
        factor,
      });
      await expect(
        hasRecentStepUp({ redis: mockRedis, userPublicId: 'u', sessionPublicId: 's' }),
      ).resolves.toBe(true);
      expect(
        isStrongStepUpFactor(
          await findRecentStepUpFactor({
            redis: mockRedis,
            userPublicId: 'u',
            sessionPublicId: 's',
          }),
        ),
      ).toBe(false);
    },
  );

  it('the strong gate fails closed with no session id', async () => {
    await recordRecentStepUp({
      redis: mockRedis,
      userPublicId: 'u',
      sessionPublicId: 's',
      factor: 'password',
    });
    expect(
      isStrongStepUpFactor(
        await findRecentStepUpFactor({
          redis: mockRedis,
          userPublicId: 'u',
          sessionPublicId: undefined,
        }),
      ),
    ).toBe(false);
  });

  it('fails the strong gate closed on a stored value that is not a strong factor', async () => {
    store.set('step-up:u:s', 'not-a-factor');
    expect(
      isStrongStepUpFactor(
        await findRecentStepUpFactor({ redis: mockRedis, userPublicId: 'u', sessionPublicId: 's' }),
      ),
    ).toBe(false);
  });
});
