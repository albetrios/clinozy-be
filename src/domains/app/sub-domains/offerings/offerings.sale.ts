import { OfferingsRepository } from './offerings.repository.js';

const offeringsRepository = new OfferingsRepository();

/** Why an offering cannot be newly sold or booked at a branch (O13, O5). */
export type OfferingSaleRefusal = 'not_active' | 'not_at_branch';

/**
 * O13, O5: why an offering cannot be newly sold or booked at a branch, or null when it can — one
 * rule for the invoice lines and the bookings.
 *
 * @remarks
 * - **Algorithm:** a missing, deleted or switched-off offering is `not_active` (when `checkActive`);
 *   one that lists branches (`app.offering_branches`) but not this one is `not_at_branch` — an
 *   offering that lists none is sold at every branch.
 * - **Notes:** pure — the caller reads the offering and its branches (in bulk for an invoice).
 */
export function offeringSaleRefusal(options: {
  isActive: boolean;
  offeredBranchIds: readonly number[];
  branchId: number;
  checkActive?: boolean;
}): OfferingSaleRefusal | null {
  if (options.checkActive !== false && !options.isActive) return 'not_active';
  const { offeredBranchIds } = options;
  if (offeredBranchIds.length > 0 && !offeredBranchIds.includes(options.branchId)) {
    return 'not_at_branch';
  }
  return null;
}

/**
 * {@link offeringSaleRefusal} for one offering by its internal id, read on the request's unit of
 * work — a booking's check.
 *
 * @remarks
 * - **Algorithm:** reads the live offering `FOR SHARE` (a deleted one with `checkActive: false`),
 *   then its branches. The share lock holds the offering until the caller's unit of work ends, so a
 *   switch-off or a new branch list (which locks the row `FOR UPDATE` first) waits for the booking
 *   to commit, and a booking that comes second waits for it and reads the new state.
 * - **Side effects:** the row lock, until the unit of work ends.
 */
export async function findOfferingSaleRefusal(options: {
  offeringId: number;
  branchId: number;
  checkActive: boolean;
}): Promise<OfferingSaleRefusal | null> {
  const offering = await offeringsRepository.findById(options.offeringId, {
    forShare: true,
    includeDeleted: !options.checkActive,
  });
  if (!offering) return 'not_active';
  const offered = await offeringsRepository.findOfferedBranches([options.offeringId]);
  return offeringSaleRefusal({
    isActive: offering.is_active === true,
    offeredBranchIds: offered.get(options.offeringId) ?? [],
    branchId: options.branchId,
    checkActive: options.checkActive,
  });
}
