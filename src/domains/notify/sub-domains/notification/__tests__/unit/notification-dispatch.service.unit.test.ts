import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nextForBackgroundWork } from '@/shared/middlewares/core/i18n.middleware.js';
import type {
  NotificationChoiceRow,
  NotificationRecipientRow,
  NotificationRepository,
  OrganizationNotificationRuleRow,
} from '@/domains/notify/sub-domains/notification/notification.repository.js';
import type { NotificationType } from '@/shared/constants/notification.constants.js';

const { scheduleCommitDispatchMock, recordOutboxEmailMock, isMailConfiguredMock } = vi.hoisted(
  () => ({
    scheduleCommitDispatchMock: vi.fn(),
    recordOutboxEmailMock: vi.fn(),
    isMailConfiguredMock: vi.fn(),
  }),
);

vi.mock('@/core/events/event-bus.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  scheduleCommitDispatch: scheduleCommitDispatchMock,
}));
// No Postgres in the unit lane: each savepoint runs its callback directly.
vi.mock('@/infrastructure/database/transaction.js', () => ({
  withSavepoint: vi.fn(async (callback: () => Promise<unknown>) => callback()),
}));
vi.mock('@/infrastructure/mail/queues/mail.queue.js', () => ({
  recordOutboxEmail: recordOutboxEmailMock,
}));
vi.mock('@/infrastructure/mail/mail.service.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isMailConfigured: isMailConfiguredMock,
}));

import {
  buildNotificationEmailDedupeKey,
  createNotificationDispatch,
  type DispatchNotificationInput,
} from '@/domains/notify/sub-domains/notification/notification-dispatch.service.js';

const NOTIFICATION_PUBLIC_ID = 'ntf_9z3rura5kqvcv8zggriym';
const MAIL_OUTBOX_TOKEN = '6b1d2e8f-3c4a-4b5d-8e9f-0a1b2c3d4e5f'; // gitleaks:allow
const RECIPIENT_ONE: NotificationRecipientRow = {
  id: 1,
  publicId: 'usr_one',
  email: 'one@example.com',
};
const RECIPIENT_TWO: NotificationRecipientRow = {
  id: 2,
  publicId: 'usr_two',
  email: 'two@example.com',
};

/** An organization rule row as the repository answers it: the column defaults, then `overrides`. */
function rule(
  channel: string,
  overrides: Partial<Omit<OrganizationNotificationRuleRow, 'channel'>> = {},
): OrganizationNotificationRuleRow {
  return {
    notification_type: 'membership.invite_accepted',
    channel,
    default_enabled: true,
    is_mandatory: false,
    is_muted: false,
    ...overrides,
  };
}

/** Recipient 1's stored choice for a channel. */
function choice(options: { channel: string; isEnabled: boolean }): NotificationChoiceRow {
  return {
    user_id: 1,
    notification_type: 'membership.invite_accepted',
    channel: options.channel,
    is_enabled: options.isEnabled,
  };
}

function setup({
  choices = [],
  rules = [],
  recipients = [RECIPIENT_ONE, RECIPIENT_TWO],
}: {
  choices?: NotificationChoiceRow[];
  rules?: OrganizationNotificationRuleRow[];
  recipients?: NotificationRecipientRow[];
} = {}) {
  const repository = {
    findOrganizationPublicIdByOrganizationId: vi.fn(async (): Promise<string | null> => 'org_one'),
    resolveRecipientsForDispatch: vi.fn(async () => recipients),
    listNotificationChoices: vi.fn(async () => choices),
    listOrganizationNotificationRules: vi.fn(async () => rules),
    create: vi.fn(async (_input: { data?: Record<string, unknown> }) => ({
      publicId: NOTIFICATION_PUBLIC_ID,
    })),
  };
  const dispatch = createNotificationDispatch(repository as unknown as NotificationRepository);
  return { repository, dispatch };
}

function input(overrides: Partial<DispatchNotificationInput> = {}): DispatchNotificationInput {
  return {
    recipientUserIds: [1, 2],
    organization_id: 7,
    type: 'membership.invite_accepted',
    title: 'Invitation accepted',
    message: 'Body',
    action_url: 'https://app.example.com/organization/acme',
    channels: ['in_app', 'email'],
    locale: 'en',
    dedupe_key: 'inv_one',
    ...overrides,
  };
}

// The email template's own copy comes from the locale files.
beforeAll(async () => {
  await initializeI18nextForBackgroundWork();
});

beforeEach(() => {
  vi.clearAllMocks();
  isMailConfiguredMock.mockReturnValue(true);
  recordOutboxEmailMock.mockResolvedValue(MAIL_OUTBOX_TOKEN);
});

describe('NotificationDispatch — the check before send', () => {
  it('reads the choices of every recipient, and the rules, in one query each', async () => {
    const { dispatch, repository } = setup();
    await dispatch.createAndDispatchNotification({ input: input() });

    expect(repository.listNotificationChoices).toHaveBeenCalledExactlyOnceWith({
      userInternalIds: [1, 2],
      types: ['membership.invite_accepted'],
    });
    expect(repository.listOrganizationNotificationRules).toHaveBeenCalledExactlyOnceWith({
      organization_id: 7,
      type: 'membership.invite_accepted',
    });
  });

  it('nothing chosen, no rule: an inbox row per recipient that carries the email, and its job', async () => {
    const { dispatch, repository } = setup();
    const result = await dispatch.createAndDispatchNotification({
      input: input(),
      options: { requestId: 'req-1' },
    });

    expect(repository.create).toHaveBeenCalledTimes(2);
    expect(repository.create).toHaveBeenCalledWith({
      user_id: 1,
      organization_id: 7,
      type: 'membership.invite_accepted',
      title: 'Invitation accepted',
      message: 'Body',
      action_url: 'https://app.example.com/organization/acme',
      data: { channels: ['in_app', 'email'], locale: 'en', dedupe_key: 'inv_one' },
    });
    // Public ids only travel with the post-commit task: the job outlives an id restart.
    expect(scheduleCommitDispatchMock).toHaveBeenCalledWith({
      task: {
        type: 'notification',
        notificationPublicId: NOTIFICATION_PUBLIC_ID,
        organizationPublicId: 'org_one',
        userPublicId: 'usr_one',
      },
      options: { requestId: 'req-1' },
    });
    expect(recordOutboxEmailMock).not.toHaveBeenCalled();
    expect(result).toEqual({
      inAppUserPublicIds: ['usr_one', 'usr_two'],
      emailOnlyUserPublicIds: [],
      skippedCount: 0,
      failedCount: 0,
    });
  });

  it('in-app off, email on: no row — one outbox email with the once key, sent in the bulk lane', async () => {
    const { dispatch, repository } = setup({
      choices: [choice({ channel: 'IN_APP', isEnabled: false })],
      recipients: [RECIPIENT_ONE],
    });
    const result = await dispatch.createAndDispatchNotification({
      input: input({ recipientUserIds: [1] }),
    });

    expect(repository.create).not.toHaveBeenCalled();
    expect(recordOutboxEmailMock).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: 'one@example.com',
        subject: 'Invitation accepted',
        html: expect.stringContaining('href="https://app.example.com/organization/acme"'),
        dedupeKey: 'notification:membership.invite_accepted:inv_one:usr_one',
      }),
    );
    expect(scheduleCommitDispatchMock).toHaveBeenCalledExactlyOnceWith({
      task: { type: 'mail_outbox', mailOutboxToken: MAIL_OUTBOX_TOKEN, lane: 'bulk' },
      options: undefined,
    });
    expect(result.emailOnlyUserPublicIds).toEqual(['usr_one']);
  });

  it('one person turning everything off does not touch the others', async () => {
    const { dispatch, repository } = setup({
      choices: [
        choice({ channel: 'IN_APP', isEnabled: false }),
        choice({ channel: 'EMAIL', isEnabled: false }),
      ],
    });
    const result = await dispatch.createAndDispatchNotification({ input: input() });

    expect(repository.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ user_id: 2 }),
    );
    expect(recordOutboxEmailMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ inAppUserPublicIds: ['usr_two'], skippedCount: 1 });
  });

  it('the offered channels stay an upper bound: an in-app-only notice sends no email', async () => {
    const { dispatch, repository } = setup({ rules: [rule('EMAIL', { is_mandatory: true })] });
    await dispatch.createAndDispatchNotification({ input: input({ channels: ['in_app'] }) });

    expect(repository.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ channels: ['in_app'] }) }),
    );
    expect(recordOutboxEmailMock).not.toHaveBeenCalled();
  });

  it('an email with no mail configuration is skipped, not failed', async () => {
    isMailConfiguredMock.mockReturnValue(false);
    const { dispatch } = setup({ rules: [rule('IN_APP', { is_muted: true })] });
    const result = await dispatch.createAndDispatchNotification({ input: input() });

    expect(recordOutboxEmailMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({ skippedCount: 2, failedCount: 0 });
  });

  it('a notification without an organization reads no rule and dispatches with a null one', async () => {
    const { dispatch, repository } = setup();
    const { organization_id: _organizationId, ...personal } = input();
    await dispatch.createAndDispatchNotification({ input: personal });

    expect(repository.findOrganizationPublicIdByOrganizationId).not.toHaveBeenCalled();
    expect(repository.listOrganizationNotificationRules).not.toHaveBeenCalled();
    expect(scheduleCommitDispatchMock).toHaveBeenCalledWith(
      expect.objectContaining({ task: expect.objectContaining({ organizationPublicId: null }) }),
    );
  });

  it('a recipient that does not resolve is counted and the rest go out; all failing rethrows', async () => {
    const { dispatch } = setup({ recipients: [RECIPIENT_ONE] });
    const result = await dispatch.createAndDispatchNotification({ input: input() });
    expect(result).toMatchObject({ inAppUserPublicIds: ['usr_one'], failedCount: 1 });

    await expect(
      dispatch.createAndDispatchNotification({ input: input({ recipientUserIds: [2] }) }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('one failed insert does not drop the rest', async () => {
    const { dispatch, repository } = setup();
    repository.create.mockRejectedValueOnce(new Error('insert failed'));
    const result = await dispatch.createAndDispatchNotification({ input: input() });

    expect(result).toMatchObject({ inAppUserPublicIds: ['usr_two'], failedCount: 1 });
  });

  it('a missing organization fails before any write', async () => {
    const { dispatch, repository } = setup();
    repository.findOrganizationPublicIdByOrganizationId.mockResolvedValueOnce(null);

    await expect(dispatch.createAndDispatchNotification({ input: input() })).rejects.toMatchObject({
      statusCode: 404,
    });
    expect(repository.create).not.toHaveBeenCalled();
    expect(scheduleCommitDispatchMock).not.toHaveBeenCalled();
  });

  it('the email dedupe key names the type, the once key and the person', () => {
    expect(
      buildNotificationEmailDedupeKey({
        type: 'membership.invite_accepted',
        dedupeKey: 'inv_one',
        userPublicId: 'usr_one',
      }),
    ).toBe('notification:membership.invite_accepted:inv_one:usr_one');
  });
});

const NOTHING = { inApp: false, email: false };
const IN_APP_ONLY = { inApp: true, email: false };
const EMAIL_ONLY = { inApp: false, email: true };
const BOTH = { inApp: true, email: true };

describe('NotificationDispatch — the order that decides a channel', () => {
  it.each<{
    name: string;
    type?: NotificationType;
    choices?: NotificationChoiceRow[];
    rules?: OrganizationNotificationRuleRow[];
    expected: { inApp: boolean; email: boolean };
  }>([
    { name: 'no choice, no rule: on', expected: BOTH },
    {
      name: 'a stored off is off',
      choices: [choice({ channel: 'EMAIL', isEnabled: false })],
      expected: IN_APP_ONLY,
    },
    {
      name: 'an off-by-default rule is off for a person who never chose',
      rules: [rule('EMAIL', { default_enabled: false })],
      expected: IN_APP_ONLY,
    },
    {
      name: 'a stored on beats an off-by-default rule',
      choices: [choice({ channel: 'EMAIL', isEnabled: true })],
      rules: [rule('EMAIL', { default_enabled: false })],
      expected: BOTH,
    },
    {
      name: 'a stored off beats an on-by-default rule',
      choices: [choice({ channel: 'IN_APP', isEnabled: false })],
      rules: [rule('IN_APP')],
      expected: EMAIL_ONLY,
    },
    {
      name: 'a mandatory rule beats a stored off and its own off default',
      choices: [choice({ channel: 'EMAIL', isEnabled: false })],
      rules: [rule('EMAIL', { is_mandatory: true, default_enabled: false })],
      expected: BOTH,
    },
    {
      name: 'a live mute beats a mandatory rule and a stored on',
      choices: [choice({ channel: 'EMAIL', isEnabled: true })],
      rules: [rule('EMAIL', { is_mandatory: true, is_muted: true })],
      expected: IN_APP_ONLY,
    },
    {
      name: 'both channels muted: nothing',
      rules: [rule('EMAIL', { is_muted: true }), rule('IN_APP', { is_muted: true })],
      expected: NOTHING,
    },
    {
      name: 'security.alert ignores a stored off and an off-by-default rule',
      type: 'security.alert',
      choices: [choice({ channel: 'IN_APP', isEnabled: false })],
      rules: [rule('EMAIL', { default_enabled: false })],
      expected: BOTH,
    },
    {
      name: 'system.maintenance is still silenced by a live mute',
      type: 'system.maintenance',
      rules: [rule('IN_APP', { is_muted: true })],
      expected: EMAIL_ONLY,
    },
  ])('$name', async ({ type, choices, rules, expected }) => {
    const { dispatch, repository } = setup({
      recipients: [RECIPIENT_ONE],
      ...(choices === undefined ? {} : { choices }),
      ...(rules === undefined ? {} : { rules }),
    });
    await dispatch.createAndDispatchNotification({
      input: input({ recipientUserIds: [1], ...(type === undefined ? {} : { type }) }),
    });

    const channels = repository.create.mock.calls[0]?.[0].data?.channels as string[] | undefined;
    expect({
      inApp: channels !== undefined,
      email: channels?.includes('email') ?? recordOutboxEmailMock.mock.calls.length > 0,
    }).toEqual(expected);
  });
});

describe('createAndDispatchNotification (module singleton)', () => {
  it('refuses to run before the container wired the dispatch', async () => {
    vi.resetModules();
    const fresh = await import(
      '@/domains/notify/sub-domains/notification/notification-dispatch.service.js'
    );
    await expect(fresh.createAndDispatchNotification({ input: input() })).rejects.toThrow(
      /Notification dispatch is not configured/,
    );
  });
});
