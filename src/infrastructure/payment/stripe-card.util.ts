/** A card as a person recognizes it: its brand and last four digits, never more of it. */
export type StripeCardDisplay = { brand: string; last4: string };

/**
 * The brand and last four digits of an expanded Stripe payment method, or `null` when it is an id
 * only, not a card, or absent.
 */
export function readStripeCardDisplay(paymentMethod: unknown): StripeCardDisplay | null {
  const card = (paymentMethod as { card?: { brand?: unknown; last4?: unknown } } | null | undefined)
    ?.card;
  return typeof card?.brand === 'string' && typeof card.last4 === 'string'
    ? { brand: card.brand, last4: card.last4 }
    : null;
}
