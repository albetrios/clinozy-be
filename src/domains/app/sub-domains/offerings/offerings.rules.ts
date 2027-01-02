import type { BaseRecordRules, BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { resolveRecordIds } from '@/domains/app/base-record.repository.js';
import {
  billedPriceOf,
  categorySellsSessions,
  offersRunningAt,
} from '@/domains/app/sub-domains/offerings/offers/offers.pricing.js';
import { OffersRepository } from '@/domains/app/sub-domains/offerings/offers/offers.repository.js';
import {
  ConflictError,
  fieldValidationError,
  type ValidationError,
} from '@/shared/errors/index.js';
import { calendarDateInTimeZone } from '@/shared/utils/validation/record-fields.util.js';
import type { OFFERING_CATEGORY_VALUES } from './offerings.constants.js';
import { OfferingsRepository } from './offerings.repository.js';
import { offerings } from './offerings.schema.js';
import type { OfferingBilledPrice } from './offerings.types.js';

const offersRepository = new OffersRepository();
const offeringsRepository = new OfferingsRepository();

/** The GST a consultation starts with — consultations are exempt (offerings rule). */
const CONSULTATION_GST_PERCENT = 0;
/** The GST every other offering (a procedure, package or product) starts with. */
const PROCEDURE_GST_PERCENT = 18;
/** The category that is a consultation. */
const CONSULTATION: (typeof OFFERING_CATEGORY_VALUES)[number] = 'consultation';

/** The 400 naming the price field that breaks `min_price` ≤ `offer_price` ≤ `price` (O4). */
function priceOrderError({
  field,
  messageKey,
}: {
  field: 'offer_price' | 'min_price';
  messageKey: string;
}): ValidationError {
  return fieldValidationError({ field, messageKey });
}

/**
 * O4: an offering's prices keep `min_price` ≤ `offer_price` ≤ `price` — an empty offer price is the
 * list price, an empty lowest price is 0. Checked on a create's values and on the row a `PATCH`
 * would leave.
 *
 * @remarks
 * - **Failure modes:** `ValidationError` (400) on `offer_price` when it is above the price, else on
 *   `min_price` when it is above the offer price (or the price, without one).
 * - **Notes:** the database CHECKs (`chk_offerings_*_within_*`) hold the same order.
 */
export function assertOfferingPriceOrder(values: Record<string, unknown>): void {
  const price = Number(values.price);
  const offerPrice = values.offer_price == null ? null : Number(values.offer_price);
  const minPrice = values.min_price == null ? 0 : Number(values.min_price);
  if (offerPrice !== null && offerPrice > price) {
    throw priceOrderError({
      field: 'offer_price',
      messageKey: 'errors:validation.offeringOfferPriceAbovePrice',
    });
  }
  if (offerPrice !== null && minPrice > offerPrice) {
    throw priceOrderError({
      field: 'min_price',
      messageKey: 'errors:validation.offeringMinPriceAboveOfferPrice',
    });
  }
  if (offerPrice === null && minPrice > price) {
    throw priceOrderError({
      field: 'min_price',
      messageKey: 'errors:validation.offeringMinPriceAbovePrice',
    });
  }
}

/** What {@link attachBilledPrices} reads of a serialized offering. */
interface BilledPriceInput {
  id: string;
  category: string;
  price: number;
  offer_price: number | null;
  min_price: number | null;
  is_active: boolean;
  branch_ids: string[];
  billed_prices: OfferingBilledPrice[];
}

/**
 * Fills each offering's `billed_prices` — what a bill of today takes (routes-final §3.10, M26,
 * it-23 bugs 178 and 182): one entry per branch a bill takes the offering at — every branch it is
 * offered at (none listed = every branch of the organization, O5), switched on or off, as the bill
 * accepts either — led by the no-branch entry (`branch_id` null): the price a bill at ANY of those
 * branches takes unless an offer of only some of them beats it there.
 *
 * @remarks
 * - **Algorithm:** the bill's own rule — {@link billedPriceOf} on the candidates
 *   `OffersRepository.findOfferCandidates` reads, picked by {@link offersRunningAt}, on the
 *   organization's today. A branch entry weighs the offers that run at that branch, exactly as a
 *   bill there; the no-branch entry only the offers that run at every branch the offering is
 *   offered at, so an offer of one branch (or of a branch it is not sold at) never lowers it.
 *   Three reads per response whatever the page size: the offerings' ids, their offers, the
 *   organization's branches.
 * - **Failure modes:** none of its own.
 * - **Notes:** empty for an offering no bill takes today — switched off (the bill refuses an
 *   inactive offering) or offered at no branch. Runs before the controller hides `min_price`
 *   (O15): the floor raises the price for everybody; `min_price` itself is never sent to a member
 *   without `offering:lower_price:read`, though a billed price equals it when an offer goes below
 *   it.
 */
async function attachBilledPrices({
  outputs,
  context,
}: {
  outputs: BilledPriceInput[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  const ids = await resolveRecordIds({
    table: offerings,
    organizationId: context.organizationId,
    publicIds: outputs.map((output) => output.id),
  });
  const candidates = await offersRepository.findOfferCandidates([...ids.values()]);
  const branches = await offeringsRepository.findBranches(context.organizationId);
  const { timezone } = await context.ports.organizationSettings(context.scope);
  const day = calendarDateInTimeZone({ timeZone: timezone });
  for (const output of outputs) {
    const internalId = ids.get(output.id);
    const offers = internalId === undefined ? [] : (candidates.get(internalId) ?? []);
    const offeredAt =
      output.branch_ids.length === 0
        ? branches
        : branches.filter((branch) => output.branch_ids.includes(branch.public_id));
    if (!output.is_active || offeredAt.length === 0) {
      output.billed_prices = [];
      continue;
    }
    const entry = ({
      branchId,
      branchIds,
    }: {
      branchId: string | null;
      branchIds: number[];
    }): OfferingBilledPrice => {
      const billed = billedPriceOf({
        price: output.price,
        offerPrice: output.offer_price,
        minPrice: output.min_price ?? 0,
        offers: offersRunningAt({ offers, branchIds }),
        day,
        sellsSessions: categorySellsSessions(output.category),
      });
      return {
        branch_id: branchId,
        price: billed.rate,
        price_offer_id: billed.priceOfferId,
        extra_offer_id: billed.extraOfferId,
        extra_sessions: billed.extraSessions,
      };
    };
    output.billed_prices = [
      entry({ branchId: null, branchIds: offeredAt.map((branch) => branch.id) }),
      ...offeredAt.map((branch) => entry({ branchId: branch.public_id, branchIds: [branch.id] })),
    ];
  }
}

/**
 * Bug 182 by the other door: an offering a live or scheduled extra-sessions offer names keeps a
 * category that sells sessions — changed to a product or a consultation, or restored as one, the
 * offer's free session would be promised and never given.
 *
 * @remarks
 * - **Algorithm:** only when `category` (the one the save leaves, or the restored row's) sells no
 *   sessions ({@link categorySellsSessions}); then one read (`OffersRepository.hasRunningExtraOffer`).
 *   On an update and on a restore the offering row is already locked `FOR UPDATE`, and an offer
 *   save locks the offerings it names `FOR SHARE`, deleted ones too, so the two cannot interleave:
 *   one waits and then sees the other. A restore covers the offer resumed while the offering was
 *   deleted (the offer's own check skips a deleted offering), or saved before the rule.
 * - **Failure modes:** `ConflictError` (409, `offering_in_extra_offer`) — take the offering off
 *   that offer first (a paused or ended offer no longer counts, but it cannot be resumed,
 *   extended or restored while it names the offering).
 */
async function assertNoRunningExtraOffer({
  category,
  offeringId,
  context,
}: {
  category: unknown;
  offeringId: number;
  context: BaseRecordWriteContext;
}): Promise<void> {
  if (categorySellsSessions(category)) return;
  const named = await offersRepository.hasRunningExtraOffer({
    organizationId: context.organizationId,
    offeringId,
  });
  if (named) {
    throw new ConflictError('errors:offeringInExtraOffer').withReason('offering_in_extra_offer');
  }
}

/**
 * The offerings rules (launch ROUTE #63, rebuilt at #128 — routes-final 3.B): a new offering
 * without a GST rate gets its category's — 0% for a consultation, 18% otherwise; changing the
 * category later leaves it.
 *
 * @remarks
 * - **Notes:** prices need no code of their own — `offering:create` sets them and `offering:update`
 *   changes them (O3); the lowest price is hidden without `offering:lower_price:read` in the
 *   controller (O15); every response carries `billed_prices` (routes-final §3.10,
 *   {@link attachBilledPrices}) — the floor counted in, `min_price` itself never sent to a member
 *   who may not read it (a billed price equals it when an offer goes below it); a category change
 *   to one that sells no sessions, and the restore of an offering of such a category, is refused
 *   while a running extra-sessions offer names the offering ({@link assertNoRunningExtraOffer}).
 */
export const offeringsRules: BaseRecordRules = {
  prepareCreate: (values) => {
    if (values.gst_percent === undefined) {
      values.gst_percent =
        (values.category ?? 'treatment') === CONSULTATION
          ? CONSULTATION_GST_PERCENT
          : PROCEDURE_GST_PERCENT;
    }
  },
  prepareUpdate: async (values, existing, context) => {
    // The same category sent again is no change.
    if (values.category === undefined || values.category === existing.category) return;
    await assertNoRunningExtraOffer({
      category: values.category,
      offeringId: Number(existing.id),
      context,
    });
  },
  prepareRestore: (deleted, context) =>
    assertNoRunningExtraOffer({
      category: deleted.category,
      offeringId: Number(deleted.id),
      context,
    }),
  decorate: (outputs, context) =>
    attachBilledPrices({ outputs: outputs as unknown as BilledPriceInput[], context }),
};
