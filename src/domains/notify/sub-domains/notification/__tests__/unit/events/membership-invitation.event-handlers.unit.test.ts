import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '@/shared/config/env.config.js';
import { DEFAULT_FRONTEND_URL } from '@/shared/constants/index.js';
import { initializeI18nextForBackgroundWork } from '@/shared/middlewares/core/i18n.middleware.js';

const createAndDispatchNotificationMock = vi.fn();

vi.mock('@/domains/notify/sub-domains/notification/notification-dispatch.service.js', () => ({
  createAndDispatchNotification: (...arguments_: unknown[]) =>
    createAndDispatchNotificationMock(...arguments_),
}));

const invalidateUnreadCountsMock = vi.fn();
vi.mock('@/domains/notify/sub-domains/notification/notification-unread-count.cache.js', () => ({
  invalidateCachedUnreadNotificationCounts: (...arguments_: unknown[]) =>
    invalidateUnreadCountsMock(...arguments_),
}));

// Email copy comes from the locale files, as in the API and the worker.
beforeAll(async () => {
  await initializeI18nextForBackgroundWork();
});

describe('membership-invitation notification handlers (item #10, launch D84)', () => {
  let emitAccepted: (payload: unknown) => Promise<void>;
  let emitDeclined: (payload: unknown) => Promise<void>;

  beforeAll(async () => {
    // One cold import + handler registration for the file — avoids per-test
    // `vi.resetModules()` + event-bus re-import that flakes under parallel fork load.
    const { eventBus } = await import('@/core/events/event-bus.js');
    const { MEMBERSHIP_INVITATION_EVENT } = await import(
      '@/domains/tenancy/sub-domains/membership/membership-invitation/events/membership-invitation.events.js'
    );
    const { registerMembershipInvitationNotificationHandlers } = await import(
      '@/domains/notify/sub-domains/notification/events/membership-invitation.event-handlers.js'
    );
    registerMembershipInvitationNotificationHandlers();
    emitAccepted = async (payload: unknown) => {
      await eventBus.emit({
        type: MEMBERSHIP_INVITATION_EVENT.ACCEPTED,
        payload,
        timestamp: new Date(),
      });
    };
    emitDeclined = async (payload: unknown) => {
      await eventBus.emit({
        type: MEMBERSHIP_INVITATION_EVENT.DECLINED,
        payload,
        timestamp: new Date(),
      });
    };
  }, 60_000);

  beforeEach(() => {
    createAndDispatchNotificationMock.mockReset();
    createAndDispatchNotificationMock.mockResolvedValue({
      inAppUserPublicIds: [],
      emailOnlyUserPublicIds: [],
      skippedCount: 0,
      failedCount: 0,
    });
    invalidateUnreadCountsMock.mockReset();
    invalidateUnreadCountsMock.mockResolvedValue(undefined);
  });

  const frontendOrigin = new URL(env.FRONTEND_URL ?? DEFAULT_FRONTEND_URL).origin;

  function payload(overrides: Record<string, unknown> = {}) {
    return {
      recipient_user_ids: [11, 22],
      invitation_public_id: 'inv_one',
      organization_id: 7,
      organization_name: 'Acme',
      organization_slug: 'acme',
      invitee_name: 'Dana Scully',
      locale: 'en',
      ...overrides,
    };
  }

  it('offers an accepted invitation in the app and by email to every manager, in one dispatch', async () => {
    await emitAccepted(payload());

    expect(createAndDispatchNotificationMock).toHaveBeenCalledExactlyOnceWith({
      input: {
        recipientUserIds: [11, 22],
        organization_id: 7,
        type: 'membership.invite_accepted',
        title: 'Invitation accepted',
        message: 'Dana Scully accepted your invitation to join Acme.',
        action_url: `${frontendOrigin}/organization/acme/today#settings/organization/members`,
        channels: ['in_app', 'email'],
        locale: 'en',
        dedupe_key: 'inv_one',
      },
    });
  });

  it("writes the notification in the organization's language", async () => {
    await emitAccepted(payload({ organization_name: 'Acme & Co', locale: 'es' }));

    expect(createAndDispatchNotificationMock).toHaveBeenCalledWith({
      input: expect.objectContaining({
        title: 'Invitación aceptada',
        message: 'Dana Scully aceptó tu invitación para unirse a Acme & Co.',
        locale: 'es',
      }),
    });
  });

  it('tells the inviter in the app only when an invitation is declined', async () => {
    await emitDeclined(payload({ recipient_user_ids: [11] }));

    expect(createAndDispatchNotificationMock).toHaveBeenCalledExactlyOnceWith({
      input: expect.objectContaining({
        recipientUserIds: [11],
        organization_id: 7,
        type: 'membership.invite_declined',
        title: 'Invitation declined',
        message: 'Dana Scully declined your invitation to join Acme.',
        action_url: `${frontendOrigin}/organization/acme/today#settings/organization/members`,
        channels: ['in_app'],
        dedupe_key: 'inv_one',
      }),
    });
  });

  it("links to the site's root when the organization has no slug", async () => {
    await emitAccepted(payload({ organization_slug: null }));

    expect(createAndDispatchNotificationMock).toHaveBeenCalledWith({
      input: expect.objectContaining({ action_url: `${frontendOrigin}/` }),
    });
  });

  it('drops the cached unread count only of the people who got an inbox row', async () => {
    createAndDispatchNotificationMock.mockResolvedValue({
      inAppUserPublicIds: ['usr_first'],
      emailOnlyUserPublicIds: ['usr_second'],
      skippedCount: 0,
      failedCount: 0,
    });

    await emitAccepted(payload());

    expect(invalidateUnreadCountsMock).toHaveBeenCalledExactlyOnceWith(['usr_first']);
  });

  it('a failed dispatch never escapes the handler, and invalidates nothing', async () => {
    createAndDispatchNotificationMock.mockRejectedValue(new Error('boom'));

    await expect(emitAccepted(payload())).resolves.toBeUndefined();

    expect(invalidateUnreadCountsMock).not.toHaveBeenCalled();
  });

  it('a failed cache invalidation never escapes the handler', async () => {
    // Accepting an invitation must not fail because Redis did. The cost of swallowing is a badge
    // that stays low until the TTL expires, which the cache module documents as the bounded error.
    invalidateUnreadCountsMock.mockRejectedValue(new Error('redis down'));

    await expect(emitAccepted(payload())).resolves.toBeUndefined();
  });
});
