import { paiseOf } from '@/shared/utils/validation/record-fields.util.js';
import { OFFERING_SESSION_CATEGORY_VALUES } from '@/domains/app/sub-domains/offerings/offerings.constants.js';
import { OFFER_KIND, OFFER_STATUS } from './offers.constants.js';
import { offerStatusOn } from './offers.rules.js';
import type { BilledPrice, OfferCandidate } from './offers.types.js';

/**
 * Whether an offering category sells sessions — treatments, packages and laser hair removal: its
 * line creates a patient offering (PK4), and only there an extra-sessions offer gives anything.
 */
export function categorySellsSessions(category: unknown): boolean {
  return (OFFERING_SESSION_CATEGORY_VALUES as readonly unknown[]).includes(category);
}

/**
 * The candidates that run at every one of `branchIds` (O5): an every-branch offer, or one whose
 * branches cover them all. A bill passes its one branch; the offerings list's no-branch entry
 * passes every active branch the offering is sold at — so an offer of one branch never lowers the
 * price quoted for "any branch". With no branch given, only every-branch offers run.
 */
export function offersRunningAt({
  offers,
  branchIds,
}: {
  offers: readonly OfferCandidate[];
  branchIds: readonly number[];
}): OfferCandidate[] {
  return offers.filter(
    (offer) =>
      offer.branch_ids.length === 0 ||
      (branchIds.length > 0 && branchIds.every((branchId) => offer.branch_ids.includes(branchId))),
  );
}

/**
 * A price offer applied to a base (rupees): a percentage rounds to the whole rupee (₹1,350 at 15%
 * off is ₹1,148 — the screen's "Billed today"), an amount off never goes below 0, a fixed price
 * never raises the base; an extra-sessions offer leaves the price.
 */
function priceAfter({ base, offer }: { base: number; offer: OfferCandidate }): number {
  switch (offer.kind) {
    case OFFER_KIND.PERCENT:
      return Math.round(base * (1 - offer.value / 100));
    case OFFER_KIND.AMOUNT:
      return Math.max(0, paiseOf(base) - paiseOf(offer.value)) / 100;
    case OFFER_KIND.FIXED:
      return offer.value > 0 ? Math.min(base, offer.value) : base;
    default:
      return base;
  }
}

/**
 * The price an offering bills on a day at a branch — "billing applies the same rule" as the
 * offerings list's "Billed today" (routes-final §3.10, M26).
 *
 * @remarks
 * - **Algorithm:** the base is the offer price when one is set above 0 and below the list price,
 *   else the list price. Of the candidates live on `day` ({@link offerStatusOn} — the offers list's
 *   own status rule), price offers don't stack: the lowest result wins (a tie keeps the earlier
 *   candidate); extra-sessions offers don't stack either — the most sessions win — but combine
 *   with a price offer — and only on an offering that sells sessions (`sellsSessions`, PK4): on a
 *   product or a consultation an extra-sessions offer gives nothing, so it is not named either.
 *   The rate is then raised to the lowest price (`min_price`, 0 = none).
 * - **Failure modes:** none — pure.
 * - **Notes:** the caller passes only offers that name the offering and run at the branch
 *   ({@link offersRunningAt}), newest first — the offers list's order inside "live".
 */
export function billedPriceOf(options: {
  price: number;
  offerPrice: number | null;
  minPrice: number;
  offers: readonly OfferCandidate[];
  day: string;
  /** The offering's category sells sessions (PK4) — else extra-sessions offers are skipped. */
  sellsSessions: boolean;
}): BilledPrice {
  const { price, offerPrice, minPrice } = options;
  const base = offerPrice !== null && offerPrice > 0 && offerPrice < price ? offerPrice : price;
  let rate = base;
  let priceOfferId: string | null = null;
  let extraSessions = 0;
  let extraOfferId: string | null = null;
  for (const offer of options.offers) {
    if (offerStatusOn({ offer, today: options.day }) !== OFFER_STATUS.LIVE) continue;
    if (offer.kind === OFFER_KIND.EXTRA) {
      if (options.sellsSessions && offer.value > extraSessions) {
        extraSessions = offer.value;
        extraOfferId = offer.id;
      }
      continue;
    }
    const after = priceAfter({ base, offer });
    if (paiseOf(after) < paiseOf(rate)) {
      rate = after;
      priceOfferId = offer.id;
    }
  }
  if (minPrice > 0 && paiseOf(rate) < paiseOf(minPrice)) rate = minPrice;
  return { rate, priceOfferId, extraSessions, extraOfferId };
}
