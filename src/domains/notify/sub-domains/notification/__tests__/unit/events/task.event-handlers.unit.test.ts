import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { initializeI18nextForBackgroundWork } from '@/shared/middlewares/core/i18n.middleware.js';

const createAndDispatchNotificationMock = vi.fn();
vi.mock('@/domains/notify/sub-domains/notification/notification-dispatch.service.js', () => ({
  createAndDispatchNotification: (...arguments_: unknown[]) =>
    createAndDispatchNotificationMock(...arguments_),
}));
vi.mock('@/domains/notify/sub-domains/notification/notification-unread-count.cache.js', () => ({
  invalidateCachedUnreadNotificationCounts: vi.fn().mockResolvedValue(undefined),
}));

beforeAll(async () => {
  await initializeI18nextForBackgroundWork();
});

/** The `task.released` notice (iteration 21, QA #171): the queues named in the reader's language. */
describe('task notification handlers', () => {
  let emitReleased: (payload: Record<string, unknown>) => Promise<void>;

  beforeAll(async () => {
    const { eventBus } = await import('@/core/events/event-bus.js');
    const { TASK_EVENT } = await import('@/domains/app/sub-domains/tasks/events/tasks.events.js');
    const { registerTaskNotificationHandlers } = await import(
      '@/domains/notify/sub-domains/notification/events/task.event-handlers.js'
    );
    registerTaskNotificationHandlers();
    emitReleased = async (payload) => {
      await eventBus.emit({ type: TASK_EVENT.RELEASED, payload, timestamp: new Date() });
    };
  }, 60_000);

  beforeEach(() => {
    createAndDispatchNotificationMock.mockReset().mockResolvedValue({
      inAppUserPublicIds: [],
      emailOnlyUserPublicIds: [],
      skippedCount: 0,
      failedCount: 0,
    });
  });

  /** The message of the one notification the handler dispatched. */
  async function messageFor(overrides: Record<string, unknown>): Promise<string> {
    await emitReleased({
      recipient_user_id: 11,
      organization_id: 7,
      organization_slug: 'acme',
      member_name: 'Dev',
      task_count: 2,
      queues: ['front_desk'],
      dedupe_key: 'task-released:1:0',
      locale: 'en',
      ...overrides,
    });
    expect(createAndDispatchNotificationMock).toHaveBeenCalledOnce();
    const [[request]] = createAndDispatchNotificationMock.mock.calls as [
      [{ input: { message: string } }],
    ];
    return request.input.message;
  }

  it('names one queue in English', async () => {
    expect(await messageFor({})).toBe(
      'Dev can no longer open 2 open tasks — they went to the Front desk list.',
    );
  });

  it('names several queues as a list, in the plural', async () => {
    expect(await messageFor({ queues: ['front_desk', 'counsellor'] })).toBe(
      'Dev can no longer open 2 open tasks — they went to the Front desk and Counsellor lists.',
    );
  });

  it('writes the queue names in Spanish for a Spanish clinic', async () => {
    expect(await messageFor({ locale: 'es', task_count: 1, queues: ['front_desk'] })).toBe(
      'Dev ya no puede abrir 1 tarea abierta; pasó a la lista de Recepción.',
    );
    createAndDispatchNotificationMock.mockClear();
    expect(await messageFor({ locale: 'es', queues: ['front_desk', 'admin'] })).toBe(
      'Dev ya no puede abrir 2 tareas abiertas; pasaron a las listas de Recepción y Administración.',
    );
  });
});
