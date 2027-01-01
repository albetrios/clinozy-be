/**
 * What an offering bills today at a branch (routes-final §3.10, M26) — the price the invoice takes,
 * worked out by the bill's own rule, so a member who may not see the lowest price still sees the
 * billed one (it-23 bug 178).
 */
export interface OfferingBilledPrice {
  /** `brn_…`; null = no single branch picked — every offer naming the offering counts. */
  branch_id: string | null;
  /** The rate a bill of today takes (rupees) — the best live offer, never below the lowest price. */
  price: number;
  /** `ofr_…` — the price offer that wins, or null. */
  price_offer_id: string | null;
  /** `ofr_…` — the extra-sessions offer that wins, or null (always null where no sessions are sold). */
  extra_offer_id: string | null;
  /** The free sessions a unit adds; 0 without one, and on a product or a consultation (PK4). */
  extra_sessions: number;
}

/** An offering as the API returns it (launch ROUTE #11, rebuilt at #128 — routes-final 3.B.6). */
export interface OfferingOutput {
  id: string;
  /** The "#274" of the offering list — per organization, never reused */
  offering_number: number;
  name: string;
  category: string;
  specialty: string;
  tone: string;
  /** The list price, rupees. */
  price: number;
  /** The lowest the desk may bill; `null` without `offering:lower_price:read` (O15). */
  min_price: number | null;
  duration_minutes: number;
  sessions: number;
  /** Packages: days a package stays usable; 0 = no expiry */
  validity_days: number;
  gst_percent: number;
  /** `false` = not offered now (O13). */
  is_active: boolean;
  /** `ogr_…` — the menu section (O1). */
  offering_group_id: string | null;
  /** What is billed; `null` = the list price (O4). */
  offer_price: number | null;
  /** `brn_…`; empty = every branch (O5). */
  branch_ids: string[];
  is_gst_inclusive: boolean;
  /** Aliases `q` also searches (O9). */
  search_terms: string[];
  description: string | null;
  /**
   * The price billed today (the organization's day): one entry with `branch_id` null, then one
   * per active branch it is offered at (read-only, filled per response).
   */
  billed_prices: OfferingBilledPrice[];
  created_at: string;
  updated_at: string;
}
