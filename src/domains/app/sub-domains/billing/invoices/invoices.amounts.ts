import { UnprocessableEntityError } from '@/shared/errors/index.js';
import { paiseOf } from '@/shared/utils/validation/record-fields.util.js';

/** The largest amount a `numeric(12,2)` money column holds, in paise (₹9,999,999,999.99). */
const MONEY_COLUMN_MAX_PAISE = 999_999_999_999;

/**
 * C-1: every amount a bill writes fits its `numeric(12,2)` column — a line's gross and amount, the
 * subtotal and the total; one that would not is a 422 `amount_too_large`, never a database error.
 */
function assertAmountsFit(paise: readonly number[]): void {
  if (paise.every((value) => value <= MONEY_COLUMN_MAX_PAISE)) return;
  throw new UnprocessableEntityError('errors:invoiceAmountTooLarge', {
    max: '9,999,999,999.99',
  }).withReason('amount_too_large');
}
/** What a line contributes to the amounts (rupees; the rate is per unit). */
export interface InvoiceLinePricing {
  quantity: number;
  rate: number;
  discountPercent: number;
  gstPercent: number;
  isGstInclusive: boolean;
  /**
   * The amount agreed for the line, GST included (bug 185, RC14) — the line comes to it to the
   * paisa and `discountPercent` is ignored; null or absent: priced by the percent.
   */
  finalAmount?: number | null;
}

/** One line's computed amounts (rupees, to the paisa). */
export interface InvoiceLineAmounts {
  gross: number;
  /** The line's own discount plus its share of the overall discount. */
  discountAmount: number;
  /**
   * The line's own discount as a percent of its gross, 2 decimals — the percent sent, or the one an
   * agreed final amount comes to (what `discount_percent` stores and shows).
   */
  discountPercent: number;
  /** What the line comes to after both discounts, before GST is added (B10's per-unit floor reads it). */
  net: number;
  taxableAmount: number;
  gstAmount: number;
  amount: number;
}

/** An invoice's computed amounts (rupees, to the paisa). */
export interface InvoiceAmounts {
  lines: InvoiceLineAmounts[];
  subtotal: number;
  discountTotal: number;
  taxableTotal: number;
  gstTotal: number;
  total: number;
  /** What the lines come to after their own discounts — the overall discount's ceiling. */
  afterLineDiscounts: number;
}

/** Rupees to the paisa — a value in paise as rupees. */
function toRupees(paise: number): number {
  return paise / 100;
}

/** The last index whose value is above zero (−1 when none) — the line that absorbs the rounding. */
function lastIndexWithValue(values: readonly number[]): number {
  for (let index = values.length - 1; index >= 0; index -= 1) {
    if ((values[index] ?? 0) > 0) return index;
  }
  return -1;
}

/** The sum of a list of paise. */
function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/**
 * Keeps every line's share of the overall discount within what the line has left. The absorbing
 * line takes the paise the other lines' rounding left over; when it is a small line and the
 * discount covers nearly the whole bill, that can be more than the line is worth (its net would go
 * below zero). The excess moves back to the lines before it, each up to what it has left. The
 * overall discount never passes what the lines come to, so the excess always fits.
 */
function spillShareExcess(options: {
  shares: number[];
  after: readonly number[];
  fromIndex: number;
}): void {
  const { shares, after } = options;
  let excess = (shares[options.fromIndex] ?? 0) - (after[options.fromIndex] ?? 0);
  if (excess <= 0) return;
  shares[options.fromIndex] = after[options.fromIndex] ?? 0;
  for (let index = options.fromIndex - 1; index >= 0 && excess > 0; index -= 1) {
    const room = (after[index] ?? 0) - (shares[index] ?? 0);
    const moved = Math.min(room, excess);
    shares[index] = (shares[index] ?? 0) + moved;
    excess -= moved;
  }
}

/**
 * What a line comes to with no discount (rupees, GST included) — the most an agreed final amount
 * may be (bug 185): gross, plus GST on top when the price is without it.
 */
export function fullLineAmountOf(line: InvoiceLinePricing): number {
  const gross = line.quantity * paiseOf(line.rate);
  return toRupees(
    line.isGstInclusive ? gross : gross + Math.round((gross * line.gstPercent) / 100),
  );
}

/**
 * A line's value after its own discount, before GST is added (paise): by the percent, or — with
 * an agreed final amount — the final less the GST inside it, never above the gross (bug 185).
 */
function afterLineDiscountOf({ line, gross }: { line: InvoiceLinePricing; gross: number }): number {
  if (line.finalAmount === null || line.finalAmount === undefined) {
    return gross - Math.round((gross * paiseOf(line.discountPercent)) / 10_000);
  }
  const agreed = paiseOf(line.finalAmount);
  const beforeGst = line.isGstInclusive
    ? agreed
    : Math.round((agreed * 100) / (100 + line.gstPercent));
  return Math.min(gross, beforeGst);
}

/** The percent a line's own discount is of its gross, 2 decimals, 0–100. */
function percentOf({ discount, gross }: { discount: number; gross: number }): number {
  if (gross <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((discount * 10_000) / gross) / 100));
}

/**
 * Computes every line's and the invoice's amounts (routes-final 8.A, B9) — gross = quantity ×
 * rate; the line discount = gross × `discount_percent` ÷ 100 — or, for a line with an agreed
 * `finalAmount` (bug 185), gross less the final's value before GST; the overall discount shared across
 * the lines in proportion to what is left after their own discounts, the last line that has
 * something left absorbing the rounding (never past what it has left — any excess moves to the
 * lines before it); net = gross − both; taxable = net ÷ (1 + GST ÷ 100) when
 * the GST is inclusive, else net; GST = taxable × GST ÷ 100 (inclusive: net − taxable, so the line
 * comes to its price exactly); amount = taxable + GST. An agreed line with no share of the overall
 * discount is priced as if GST were inside its final — GST = final − taxable — so it comes to the
 * final to the paisa whatever its GST slab (GST within ½ paisa of the rate, as inclusive prices).
 *
 * @remarks
 * - **Algorithm:** whole paise throughout, each line rounded to the paisa; the totals are the
 *   lines' sums, so `total = taxable_total + gst_total` holds exactly.
 * - **Failure modes:** `UnprocessableEntityError` (422 `amount_too_large`) when a line's gross or
 *   amount, the subtotal or the total would not fit a `numeric(12,2)` column (C-1); the caller
 *   refuses an overall discount above `afterLineDiscounts` (400 `overall_discount`) before writing.
 */
export function computeInvoiceAmounts(options: {
  lines: readonly InvoiceLinePricing[];
  overallDiscount: number;
}): InvoiceAmounts {
  const gross = options.lines.map((line) => line.quantity * paiseOf(line.rate));
  const after = options.lines.map((line, index) =>
    afterLineDiscountOf({ line, gross: gross[index] ?? 0 }),
  );
  const lineDiscounts = gross.map((value, index) => value - (after[index] ?? 0));
  const afterTotal = sum(after);
  const overall = Math.min(paiseOf(options.overallDiscount), afterTotal);
  const absorbingIndex = lastIndexWithValue(after);
  const shares = after.map((value, index) =>
    index === absorbingIndex || afterTotal === 0 ? 0 : Math.floor((overall * value) / afterTotal),
  );
  if (absorbingIndex >= 0) {
    shares[absorbingIndex] = overall - sum(shares);
    spillShareExcess({ shares, after, fromIndex: absorbingIndex });
  }
  const lines = options.lines.map((line, index): InvoiceLineAmounts => {
    const net = (after[index] ?? 0) - (shares[index] ?? 0);
    const taxable = line.isGstInclusive ? Math.round((net * 100) / (100 + line.gstPercent)) : net;
    const agreed =
      line.finalAmount === null || line.finalAmount === undefined || (shares[index] ?? 0) > 0
        ? null
        : paiseOf(line.finalAmount);
    // An inclusive price, or an agreed final, is what the line comes to: its GST is the rest, never
    // a rounded extra paisa
    const gst =
      agreed !== null
        ? agreed - taxable
        : line.isGstInclusive
          ? net - taxable
          : Math.round((taxable * line.gstPercent) / 100);
    return {
      gross: toRupees(gross[index] ?? 0),
      discountAmount: toRupees((lineDiscounts[index] ?? 0) + (shares[index] ?? 0)),
      discountPercent:
        line.finalAmount === null || line.finalAmount === undefined
          ? line.discountPercent
          : percentOf({ discount: lineDiscounts[index] ?? 0, gross: gross[index] ?? 0 }),
      net: toRupees(net),
      taxableAmount: toRupees(taxable),
      gstAmount: toRupees(gst),
      amount: toRupees(taxable + gst),
    };
  });
  assertAmountsFit([
    ...gross,
    sum(gross),
    ...lines.map((line) => paiseOf(line.amount)),
    sum(lines.map((line) => paiseOf(line.amount))),
  ]);
  const totalOf = (pick: (line: InvoiceLineAmounts) => number) =>
    toRupees(sum(lines.map((line) => paiseOf(pick(line)))));
  return {
    lines,
    subtotal: toRupees(sum(gross)),
    discountTotal: totalOf((line) => line.discountAmount),
    taxableTotal: totalOf((line) => line.taxableAmount),
    gstTotal: totalOf((line) => line.gstAmount),
    total: totalOf((line) => line.amount),
    afterLineDiscounts: toRupees(afterTotal),
  };
}
