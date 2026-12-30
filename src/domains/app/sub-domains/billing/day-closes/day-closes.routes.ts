import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT } from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { DayClosesService } from './day-closes.service.js';
import { createDayClosesController } from './day-closes.controller.js';
import {
  CloseDayCloseDto,
  CreateDayCloseDto,
  ReopenDayCloseDto,
  dayClosesIdParamsDto,
  listDayClosesQueryDto,
} from './day-closes.dto.js';

/** The by-id routes' path params. */
type DayCloseParams = { Params: { day_close_id: string } };

/** What every day close answers with. */
const DAY_CLOSE_FIGURES =
  'the opening cash and who accepted it, the live figures — `cash_in`, `cash_out`, `expected_cash` (live while open: opening + cash received − cash paid), `net_by_mode`, `by_member`, `entry_count` — the count, `difference` and its reason once closed, and `events` (what happened, oldest first — render each by its `kind` and the figures it kept: `counted_cash`, `expected_cash` and `difference_reason` on a close, `opening_cash` on an opening and on a `carried` one; `text` is an English line from the server with rupees formatted in it, except on `reopened`, where it is the reason as typed; show a kind you do not know as a plain line)';

/**
 * Registers the `day-closes` routes (prefix `/api/v1/app`) — routes-final 8.E, routes 28–32.
 */
export function dayClosesRoutes(service: DayClosesService): FastifyPluginAsync {
  const controller = createDayClosesController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/day-closes',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List day closes',
          description: `Returns one page of past and open days, each with ${DAY_CLOSE_FIGURES}. Filters \`branch_id\` (several, comma-separated), \`status\` (\`open\` · \`closed\`), \`close_date_from\` / \`close_date_to\` (inclusive); sort \`close_date\` (default, newest first) or \`created_at\`. Another branch's days only with branch:read (B4). Requires payment:read.`,
          tags: ['Payment'],
          querystring: listDayClosesQueryDto,
        },
      },
      controller.list,
    );
    zodApplication.post(
      '/day-closes',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Open the day',
          description:
            "Opens a branch's day: `branch_id*` (one of yours); optional `close_date` (default the organization's today — never in the future nor more than 120 days back, a 400), `opening_source` (`carried` default — the branch's last counted cash, 0 for the first — or `recounted`) and `opening_cash` (a recount's — required then, refused otherwise: a 400). Records who accepted the opening and an `opened` (and `recounted`) event. A carried opening is read after a close of the day before it in flight has finished, and follows a later close of an earlier day while this day is open (a `carried` event — bug 77). A branch's day already open or closed is a 409 `record_already_exists`. Requires payment:update.",
          tags: ['Payment'],
          body: CreateDayCloseDto,
        },
      },
      controller.create,
    );
    zodApplication.get<DayCloseParams>(
      '/day-closes/:day_close_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get a day close',
          description: `Returns one branch's day with ${DAY_CLOSE_FIGURES}. Another branch's without branch:read is a 404. Requires payment:read.`,
          tags: ['Payment'],
          params: dayClosesIdParamsDto,
        },
      },
      controller.get,
    );
    zodApplication.post<DayCloseParams>(
      '/day-closes/:day_close_id/close',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_UPDATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Close the day',
          description:
            "Counts and closes an open day: `counted_cash*`; `difference_reason` (1–280 — required when the count differs from the expected cash, a 400); `expected_cash` — the expected cash the page showed: when the day's is now another (cash recorded while the drawer was counted), a 409 `expected_cash_moved` whose detail names the expected cash now, and nothing is written (bug 80). Stores the expected cash (opening + cash received − cash paid in the day's live payments), the difference and who closed it, records a `closed` event with those figures, carries the count to the later open days whose opening was carried, up to the next closed day (a `carried` event on each — bug 77), and locks the day — its payments can no longer be added, changed, deleted or restored (B6). A closed day is a 409 `transition_not_allowed`. Requires payment:update — whoever counts the drawer closes the day (the Front desk, Counsellor and Accountant presets hold it, beside Owner and Admin; launch D83); reopening is payment:delete.",
          tags: ['Payment'],
          params: dayClosesIdParamsDto,
          body: CloseDayCloseDto,
        },
      },
      controller.transition('close'),
    );
    zodApplication.post<DayCloseParams>(
      '/day-closes/:day_close_id/reopen',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Reopen a closed day',
          description:
            "Reopens a closed day with `reason*` (1–280 — kept on the `reopened` event); the count is cleared and the next close recomputes — the close's count, expected cash and reason stay on its `closed` event. Only today and yesterday reopen: an older day is a 422 `reopen_too_old` (bug 81). A carried opening takes the last count before the day again — a close of the day before that landed while this day was closed — with a `carried` event (bug 77). A reopened day is left to its person for 24 hours before the auto-close may close it. An open day is a 409 `transition_not_allowed`. Requires payment:delete — reopening a counted day is the Owner's, the Admin's and the Accountant's, not the counter's who closed it (launch D83).",
          tags: ['Payment'],
          params: dayClosesIdParamsDto,
          body: ReopenDayCloseDto,
        },
      },
      controller.transition('reopen'),
    );
  };
}
