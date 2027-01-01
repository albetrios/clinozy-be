import { assertMoneyBranch } from '@/domains/app/sub-domains/billing/payments/payments.ledger.js';
import { findMembershipIdOfUser, resolveRecordIds } from '@/domains/app/base-record.repository.js';
import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';
import type { BaseRecordRules, BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { organizationToday } from '@/domains/app/sub-domains/patients/patients.rules.js';
import {
  ConflictError,
  fieldValidationError,
  UnprocessableEntityError,
} from '@/shared/errors/index.js';
import {
  addDaysToCalendarDate,
  paiseOf,
  rupees,
  toAmount,
  toInstant,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  DAY_CLOSE_BACKDATE_DAYS_MAX,
  DAY_CLOSE_EVENT_KIND,
  DAY_CLOSE_KIND,
  DAY_CLOSE_OPENING_SOURCE,
  DAY_CLOSE_REOPEN_DAYS_MAX,
  DAY_CLOSE_STATUS,
} from './day-closes.constants.js';
import {
  carriedEventText,
  type DayCloseEventFigures,
  type DayCloseFigures,
  type DayClosesRepository,
  EMPTY_DAY_CLOSE_FIGURES,
} from './day-closes.repository.js';
import { day_closes } from './day-closes.schema.js';
import { DAY_CLOSE_AUTO_CLOSE_BELOW_ZERO_REASON } from './workers/day-close-auto-close.constants.js';

/** What a step writes to the day's events after its row (B27), with the figures it keeps (bug 81). */
interface PendingDayEvent extends DayCloseEventFigures {
  kind: string;
  text: string | null;
}

/** What a step writes after its row: its events. */
interface PendingDayWrite {
  events: PendingDayEvent[];
}

/** The writes in flight, by their write context — set by `prepare*`, read by `afterWrite`. */
const pendingWrites = new WeakMap<BaseRecordWriteContext, PendingDayWrite>();

/** B25: the expected cash — the opening, plus the cash received, less the cash paid that day. */
export function expectedCashOf({
  openingCash,
  figures,
}: {
  openingCash: number;
  figures: DayCloseFigures;
}): number {
  return (paiseOf(openingCash) + paiseOf(figures.cash_in) - paiseOf(figures.cash_out)) / 100;
}

/**
 * B26: what the auto-close worker counts — the expected cash, or nothing with a reason when more
 * cash left than the drawer held (a count is never below zero).
 */
export function autoCloseCountOf(expectedCash: number): {
  counted: number;
  differenceReason: string | null;
} {
  if (expectedCash >= 0) return { counted: expectedCash, differenceReason: null };
  return { counted: 0, differenceReason: DAY_CLOSE_AUTO_CLOSE_BELOW_ZERO_REASON };
}

/** The caller's membership (null for an API key or the worker). */
function membershipOf(context: BaseRecordWriteContext): Promise<number | null> {
  return findMembershipIdOfUser({ organizationId: context.organizationId, userId: context.userId });
}

/** B25: opens a day — its date (today, up to 120 days back), the carried or recounted opening, who accepted it. */
async function prepareDayOpen(options: {
  repository: DayClosesRepository;
  values: Record<string, unknown>;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, values, context } = options;
  const today = await organizationToday(context);
  values.close_date ??= today;
  const date = String(values.close_date);
  if (
    date > today ||
    date < addDaysToCalendarDate({ date: today, days: -DAY_CLOSE_BACKDATE_DAYS_MAX })
  ) {
    throw fieldValidationError({
      field: 'close_date',
      messageKey: 'errors:validation.dayCloseDateOutOfRange',
      messageParams: { days: DAY_CLOSE_BACKDATE_DAYS_MAX },
    });
  }
  const branchId = values.branch_id as number;
  // Bug 77: a close of the day before, in flight, finishes first — its count is the one carried.
  await repository.lockDayBefore({ branchId, before: date });
  const carried = (await repository.findLastCount({ branchId, before: date }))?.countedCash ?? 0;
  values.opening_source ??= DAY_CLOSE_OPENING_SOURCE.CARRIED;
  const recounted = values.opening_source === DAY_CLOSE_OPENING_SOURCE.RECOUNTED;
  if (!recounted) values.opening_cash = carried;
  values.status = DAY_CLOSE_STATUS.OPEN;
  values.opening_accepted_by_membership_id = await membershipOf(context);
  const opening = Number(values.opening_cash);
  const events: PendingDayEvent[] = [
    {
      kind: DAY_CLOSE_EVENT_KIND.OPENED,
      text: `Opening cash ${rupees(opening)}`,
      openingCash: opening,
    },
  ];
  if (recounted) {
    events.push({
      kind: DAY_CLOSE_EVENT_KIND.RECOUNTED,
      text: `Recounted ${rupees(opening)} (carried ${rupees(carried)})`,
      openingCash: opening,
    });
  }
  pendingWrites.set(context, { events });
}

/**
 * B25: reopens a closed day — the count cleared, the reason kept on its event, the close's figures
 * kept on the close's own event (bug 81). Only today and yesterday reopen (D77, bug 81): an older
 * day is 422 `reopen_too_old`. A closed branch's day stays closed without `branch:read`: reopening
 * is what lets its money change (LS20). Bug 77: a carried opening follows the day before it again —
 * a close the carry could not reach while this day was closed is taken now, with a `carried` event.
 */
async function prepareDayReopen({
  repository,
  values,
  existing,
  context,
}: {
  repository: DayClosesRepository;
  values: Record<string, unknown>;
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  await assertMoneyBranch({ branchId: existing.branch_id as number, context });
  const today = await organizationToday(context);
  const oldest = addDaysToCalendarDate({ date: today, days: -DAY_CLOSE_REOPEN_DAYS_MAX });
  if (String(existing.close_date) < oldest) {
    throw new UnprocessableEntityError('errors:dayCloseReopenTooOld', {
      date: String(existing.close_date),
    }).withReason('reopen_too_old');
  }
  const events: PendingDayEvent[] = [
    { kind: DAY_CLOSE_EVENT_KIND.REOPENED, text: String(values.reason) },
  ];
  if (existing.opening_source === DAY_CLOSE_OPENING_SOURCE.CARRIED) {
    const branchId = existing.branch_id as number;
    const date = String(existing.close_date);
    // This day is held already; the day before is taken FOR SHARE so its close in flight lands first.
    // Safe out of date order: a carry reads this day closed until the reopen commits, never waits on it.
    await repository.lockDayBefore({ branchId, before: date });
    const last = await repository.findLastCount({ branchId, before: date });
    const carried = last?.countedCash ?? 0;
    const was = toAmount(existing.opening_cash) ?? 0;
    if (last !== null && paiseOf(carried) !== paiseOf(was)) {
      values.opening_cash = carried;
      events.push({
        kind: DAY_CLOSE_EVENT_KIND.CARRIED,
        text: carriedEventText({ countedCash: carried, from: last.closeDate, was }),
        openingCash: carried,
      });
    }
  }
  pendingWrites.set(context, { events });
  delete values.reason;
  Object.assign(values, {
    expected_cash: null,
    counted_cash: null,
    difference_reason: null,
    close_kind: null,
    closed_at: null,
    closed_by_membership_id: null,
  });
}

/**
 * B25, B6: closes a day — takes it `FOR UPDATE`, stores the expected cash, wants a reason for a
 * difference. Bug 80: when the page sends the expected cash it showed and the day's is now another
 * (cash recorded while the drawer was counted), 409 `expected_cash_moved` and nothing is written.
 * Bug 77: the count is then carried to the later carried openings — before the status changes
 * (DC24), so the later days are this close's own when the update runs: the previous release's
 * carry trigger re-takes them at once and finds each at the count, and every wait on a later day
 * stays in a statement of its own.
 */
async function prepareDayClose(options: {
  repository: DayClosesRepository;
  values: Record<string, unknown>;
  existing: BaseRecordRow;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, values, existing, context } = options;
  await repository.lockForClose(existing.id);
  const figures =
    (await repository.findFigures([existing.id], context.organizationId)).get(existing.id) ??
    EMPTY_DAY_CLOSE_FIGURES;
  const expected = expectedCashOf({ openingCash: toAmount(existing.opening_cash) ?? 0, figures });
  if (
    typeof values.expected_cash === 'number' &&
    paiseOf(values.expected_cash) !== paiseOf(expected)
  ) {
    throw new ConflictError('errors:dayCloseExpectedCashMoved', {
      expected: rupees(expected),
    }).withReason('expected_cash_moved');
  }
  const counted = Number(values.counted_cash);
  if (paiseOf(counted) === paiseOf(expected)) {
    values.difference_reason = null;
  } else if (typeof values.difference_reason !== 'string') {
    throw fieldValidationError({
      field: 'difference_reason',
      messageKey: 'errors:validation.dayCloseDifferenceReasonRequired',
    });
  }
  const membershipId = await membershipOf(context);
  Object.assign(values, {
    expected_cash: expected,
    close_kind: DAY_CLOSE_KIND.MANUAL,
    closed_by_membership_id: membershipId,
  });
  await repository.carryCountedCash({
    organizationId: context.organizationId,
    branchId: existing.branch_id as number,
    closeDate: String(existing.close_date),
    countedCash: counted,
    membershipId,
    userId: context.userId,
  });
  pendingWrites.set(context, {
    events: [
      {
        kind: DAY_CLOSE_EVENT_KIND.CLOSED,
        text: `Counted ${rupees(counted)}, expected ${rupees(expected)}`,
        countedCash: counted,
        expectedCash: expected,
        differenceReason: (values.difference_reason as string | null) ?? null,
      },
    ],
  });
}

/**
 * The day-close rules (launch ROUTE #136, routes-final 8.E): opening a branch's day, counting and
 * closing it, reopening it, what happened, and the live figures a page reads.
 *
 * @remarks
 * - **Algorithm:** opening defaults to the organization's today (never in the future, up to 120
 *   days back) and to the last close's counted cash (`carried`, 0 for the first) unless recounted
 *   (B25), read after the day before is taken `FOR SHARE` (bug 77). Closing takes the day
 *   `FOR UPDATE` (B6), refuses an expected cash that moved since the page read it (bug 80), stores
 *   the expected cash — the opening plus the cash received less the cash paid in the day's live
 *   payments — wants a reason when the count differs, then carries the count to the later carried
 *   openings before the day's status changes (bug 77, DC24). Reopening — today and yesterday only (bug 81) — clears the close (the next
 *   close recomputes). Each step writes its event with the figures it keeps (B27, bug 81); a page
 *   reads the live figures, the totals per member and the events.
 * - **Failure modes:** `ValidationError` on `close_date`, `difference_reason`; `ConflictError`
 *   `expected_cash_moved`; `UnprocessableEntityError` `reopen_too_old`.
 */
export function createDayClosesRules(repository: DayClosesRepository): BaseRecordRules {
  return {
    prepareCreate: (values, context) => prepareDayOpen({ repository, values, context }),
    prepareTransition: (action, values, existing, context) =>
      action === 'reopen'
        ? prepareDayReopen({ repository, values, existing, context })
        : prepareDayClose({ repository, values, existing, context }),
    afterWrite: async (row, _change, context) => {
      const pending = pendingWrites.get(context);
      pendingWrites.delete(context);
      if (pending === undefined) return;
      const membershipId = await membershipOf(context);
      for (const event of pending.events) {
        await repository.insertEvent({
          ...event,
          organizationId: context.organizationId,
          dayCloseId: row.id,
          membershipId,
          userId: context.userId,
        });
      }
    },
    decorate: async (outputs, context) => {
      const idsByPublicId = await resolveRecordIds({
        table: day_closes,
        organizationId: context.organizationId,
        publicIds: outputs.map((output) => String(output.id)),
      });
      const ids = [...idsByPublicId.values()];
      const figures = await repository.findFigures(ids, context.organizationId);
      const members = await repository.findMemberTotals(ids, context.organizationId);
      const events = await repository.findEvents(ids);
      for (const output of outputs) {
        const id = idsByPublicId.get(String(output.id));
        if (id === undefined) continue;
        const day = figures.get(id) ?? EMPTY_DAY_CLOSE_FIGURES;
        output.cash_in = day.cash_in;
        output.cash_out = day.cash_out;
        output.net_by_mode = day.net;
        output.entry_count = day.entry_count;
        output.by_member = members.get(id) ?? [];
        if (output.status === DAY_CLOSE_STATUS.OPEN) {
          output.expected_cash = expectedCashOf({
            openingCash: Number(output.opening_cash),
            figures: day,
          });
        }
        output.events = (events.get(id) ?? []).map((event) => ({
          id: event.id,
          kind: event.kind,
          text: event.text,
          counted_cash: toAmount(event.counted_cash),
          expected_cash: toAmount(event.expected_cash),
          difference_reason: event.difference_reason,
          opening_cash: toAmount(event.opening_cash),
          membership_id: event.membership_id,
          occurred_at: toInstant(event.occurred_at),
        }));
      }
    },
  };
}
