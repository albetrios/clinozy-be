import type { BaseRecordRow } from '@/domains/app/base-record.repository.js';
import type { BaseRecordRules } from '@/domains/app/base-record.types.js';
import { fieldValidationError, type ValidationError } from '@/shared/errors/index.js';
import { calendarDateInTimeZone, toText } from '@/shared/utils/validation/record-fields.util.js';
import {
  OFFER_EXTRA_SESSIONS_MAX,
  OFFER_KIND,
  OFFER_PERCENT_MAX,
  OFFER_STATUS,
  type OfferKind,
  type OfferStatus,
} from './offers.constants.js';
import { OffersRepository } from './offers.repository.js';

const offersRepository = new OffersRepository();

/** What an offer's derived status reads. */
interface OfferStatusInput {
  is_active: unknown;
  starts_on: unknown;
  ends_on: unknown;
}

/**
 * An offer's derived status on a calendar day (O10, schema-routes "state"): paused when switched
 * off, else scheduled before its start, ended after its end, live in between. Dates are
 * `YYYY-MM-DD`, so they compare as text; an empty start is "from now", an empty end is "no end".
 */
export function offerStatusOn({
  offer,
  today,
}: {
  offer: OfferStatusInput;
  today: string;
}): OfferStatus {
  if (offer.is_active !== true) return OFFER_STATUS.PAUSED;
  if (typeof offer.starts_on === 'string' && today < offer.starts_on) return OFFER_STATUS.SCHEDULED;
  if (typeof offer.ends_on === 'string' && today > offer.ends_on) return OFFER_STATUS.ENDED;
  return OFFER_STATUS.LIVE;
}

/** The 400 on one field of an offer, with its own message. */
function offerFieldError({
  field,
  messageKey,
}: {
  field: 'value' | 'ends_on';
  messageKey: string;
}): ValidationError {
  return fieldValidationError({ field, messageKey });
}

/** Whether `value` is a whole number from 1 to `max`. */
function isWholeBetweenOneAnd({ value, max }: { value: number; max: number }): boolean {
  return Number.isInteger(value) && value >= 1 && value <= max;
}

/**
 * The offer's value fits its kind (O11) — `percent` a whole 1–100, `amount` / `fixed` rupees above
 * 0, `extra` whole sessions 1–99 — and it ends on or after it starts. Checked on a create's values
 * and on the row a `PATCH` would leave (a kind change re-checks the kept value).
 *
 * @remarks
 * - **Failure modes:** `ValidationError` (400) on `value` or `ends_on`.
 * - **Notes:** the database CHECKs (`chk_offers_value_for_kind`, `chk_offers_ends_after_starts`)
 *   hold the same rules.
 */
export function assertOfferValues(values: Record<string, unknown>): void {
  const kind = (values.kind ?? OFFER_KIND.PERCENT) as OfferKind;
  const value = Number(values.value);
  if (kind === OFFER_KIND.PERCENT && !isWholeBetweenOneAnd({ value, max: OFFER_PERCENT_MAX })) {
    throw offerFieldError({ field: 'value', messageKey: 'errors:validation.offerPercentValue' });
  }
  if (
    (kind === OFFER_KIND.AMOUNT || kind === OFFER_KIND.FIXED) &&
    (Number.isNaN(value) || value <= 0)
  ) {
    throw offerFieldError({ field: 'value', messageKey: 'errors:validation.offerAmountValue' });
  }
  if (
    kind === OFFER_KIND.EXTRA &&
    !isWholeBetweenOneAnd({ value, max: OFFER_EXTRA_SESSIONS_MAX })
  ) {
    throw offerFieldError({ field: 'value', messageKey: 'errors:validation.offerExtraValue' });
  }
  if (
    values.ends_on != null &&
    values.starts_on != null &&
    toText(values.ends_on) < toText(values.starts_on)
  ) {
    throw offerFieldError({
      field: 'ends_on',
      messageKey: 'errors:validation.offerEndsBeforeStarts',
    });
  }
}

/**
 * M26, PK4: an extra-sessions offer names only offerings that sell sessions — a treatment, a
 * package or laser hair removal; on a product or a consultation nothing would be given (it-23 bug
 * 182). Checked on a create of that kind, and on a change that sends `kind`, `value` or
 * `offering_ids` and leaves the offer of that kind — a change of its name, dates, branches or
 * `is_active` keeps an offer saved before the rule readable and editable.
 *
 * @remarks
 * - **Algorithm:** the sent `offering_ids` (the shared service hands the prepare hooks the sent
 *   reference lists as ids), else the offer's saved ones, read once and locked `FOR SHARE`
 *   (`OffersRepository.findOfferingsWithoutSessions`) — a category change of one at the same
 *   moment waits, or is waited for and seen.
 * - **Failure modes:** `ValidationError` (400) on `offering_ids` —
 *   `errors:validation.offerExtraSessionsNeedSessions`.
 */
async function assertExtraSessionsGiven(options: {
  values: Record<string, unknown>;
  sentOfferingIds: readonly number[] | undefined;
  existing?: BaseRecordRow | undefined;
  organizationId: number;
}): Promise<void> {
  const { values, existing, sentOfferingIds } = options;
  const kind = values.kind ?? existing?.kind ?? OFFER_KIND.PERCENT;
  if (kind !== OFFER_KIND.EXTRA) return;
  const touches =
    existing === undefined ||
    sentOfferingIds !== undefined ||
    values.kind !== undefined ||
    values.value !== undefined;
  if (!touches) return;
  const withoutSessions = await offersRepository.findOfferingsWithoutSessions(
    sentOfferingIds === undefined
      ? { organizationId: options.organizationId, offerId: existing!.id }
      : { organizationId: options.organizationId, offeringIds: sentOfferingIds },
  );
  if (withoutSessions.length > 0) {
    throw fieldValidationError({
      field: 'offering_ids',
      messageKey: 'errors:validation.offerExtraSessionsNeedSessions',
    });
  }
}

/** Stores an offer code uppercase — any case is accepted (O11). */
function upperCaseCode(values: Record<string, unknown>): void {
  if (typeof values.code === 'string') values.code = values.code.toUpperCase();
}

/**
 * The offers rules (launch ROUTE #128, routes-final 3.C): the code is stored uppercase (O11), an
 * extra-sessions offer names only offerings that sell sessions ({@link assertExtraSessionsGiven}),
 * and every response carries the derived `status` on the organization's today (O10).
 *
 * @remarks
 * - **Algorithm:** `decorate` reads the organization's time zone once per response and derives
 *   each offer's status with {@link offerStatusOn}.
 * - **Notes:** a code another live offer has is the unique index's 409 (`offerCodeInUse`).
 */
export const offersRules: BaseRecordRules = {
  prepareCreate: async (values, context, sentLists) => {
    upperCaseCode(values);
    await assertExtraSessionsGiven({
      values,
      sentOfferingIds: sentLists.offering_ids,
      organizationId: context.organizationId,
    });
  },
  prepareUpdate: async (values, existing, context, sentLists) => {
    upperCaseCode(values);
    await assertExtraSessionsGiven({
      values,
      sentOfferingIds: sentLists.offering_ids,
      existing,
      organizationId: context.organizationId,
    });
  },
  decorate: async (outputs, context) => {
    const { timezone } = await context.ports.organizationSettings(context.scope);
    const today = calendarDateInTimeZone({ timeZone: timezone });
    for (const output of outputs) {
      output.status = offerStatusOn({ offer: output as unknown as OfferStatusInput, today });
    }
  },
};
