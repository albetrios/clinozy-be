import { describe, expect, it } from 'vitest';
import {
  computeInvoiceAmounts,
  fullLineAmountOf,
  type InvoiceLinePricing,
} from '@/domains/app/sub-domains/billing/invoices/invoices.amounts.js';

/** A line at a rate, with defaults for the rest. */
function line(overrides: Partial<InvoiceLinePricing> & { rate: number }): InvoiceLinePricing {
  return { quantity: 1, discountPercent: 0, gstPercent: 18, isGstInclusive: false, ...overrides };
}

/**
 * The five worked invoices the clinic's accountant checks (D20, D21 — the review in
 * `docs/reviews/gst-worked-examples-2026-10-09.md`). Each figure here is the one printed there: a
 * change to the arithmetic fails this suite before it reaches a bill.
 */
describe('computeInvoiceAmounts — worked examples', () => {
  it('1. GST on top: ₹1,000 at 18% comes to ₹1,180', () => {
    const amounts = computeInvoiceAmounts({ lines: [line({ rate: 1000 })], overallDiscount: 0 });
    expect([amounts.taxableTotal, amounts.gstTotal, amounts.total]).toEqual([1000, 180, 1180]);
  });

  it('2. GST inside the price: a ₹6,000 package at 18% is ₹5,084.75 + ₹915.25', () => {
    const amounts = computeInvoiceAmounts({
      lines: [line({ rate: 6000, isGstInclusive: true })],
      overallDiscount: 0,
    });
    expect([amounts.taxableTotal, amounts.gstTotal, amounts.total]).toEqual([
      5084.75, 915.25, 6000,
    ]);
  });

  it('3. A line discount comes off before GST: ₹1,000 less 10% is ₹900 + ₹162', () => {
    const amounts = computeInvoiceAmounts({
      lines: [line({ rate: 1000, discountPercent: 10 })],
      overallDiscount: 0,
    });
    expect([amounts.discountTotal, amounts.taxableTotal, amounts.gstTotal, amounts.total]).toEqual([
      100, 900, 162, 1062,
    ]);
  });

  it('4. An overall discount is shared across the lines by value, before GST (D20)', () => {
    const amounts = computeInvoiceAmounts({
      lines: [
        line({ rate: 2500 }),
        line({ rate: 750, quantity: 2 }),
        line({ rate: 500, gstPercent: 0 }),
      ],
      overallDiscount: 450,
    });
    expect(
      amounts.lines.map((each) => [each.discountAmount, each.taxableAmount, each.gstAmount]),
    ).toEqual([
      [250, 2250, 405],
      [150, 1350, 243],
      [50, 450, 0],
    ]);
    expect([amounts.taxableTotal, amounts.gstTotal, amounts.total]).toEqual([4050, 648, 4698]);
  });

  it('5. Medicines at MRP (GST inside) next to a service (GST on top), with both discounts', () => {
    const amounts = computeInvoiceAmounts({
      lines: [
        line({ rate: 236.5, quantity: 2, gstPercent: 12, isGstInclusive: true }),
        line({ rate: 89, gstPercent: 5, isGstInclusive: true }),
        line({ rate: 1200, discountPercent: 5 }),
      ],
      overallDiscount: 100,
    });
    expect(
      amounts.lines.map((each) => [
        each.discountAmount,
        each.taxableAmount,
        each.gstAmount,
        each.amount,
      ]),
    ).toEqual([
      [27.79, 397.51, 47.7, 445.21],
      [5.22, 79.79, 3.99, 83.78],
      [126.99, 1073.01, 193.14, 1266.15],
    ]);
    expect([
      amounts.subtotal,
      amounts.discountTotal,
      amounts.taxableTotal,
      amounts.gstTotal,
      amounts.total,
    ]).toEqual([1762, 160, 1550.31, 244.83, 1795.14]);
  });

  it('never takes a small last line below zero when the discount covers nearly the whole bill', () => {
    // Found by the property suite: the last line took the other lines' rounding and went to −₹0.01
    const amounts = computeInvoiceAmounts({
      lines: [
        line({
          quantity: 15,
          rate: 10256.27,
          discountPercent: 0.04,
          gstPercent: 0,
          isGstInclusive: true,
        }),
        line({ quantity: 4, rate: 5926.44, discountPercent: 37.27, gstPercent: 28 }),
        line({ quantity: 10, rate: 33142.15, discountPercent: 0.05, isGstInclusive: true }),
        line({ quantity: 5, rate: 15713.99, discountPercent: 99.23, gstPercent: 5 }),
        line({ quantity: 18, rate: 19352.12, discountPercent: 29.92, gstPercent: 28 }),
        line({ quantity: 2, rate: 0.05, discountPercent: 32.8 }),
      ],
      overallDiscount: 690245.54,
    });
    for (const each of amounts.lines) {
      expect(each.net).toBeGreaterThanOrEqual(0);
      expect(each.taxableAmount).toBeGreaterThanOrEqual(0);
    }
    expect(Math.round(amounts.discountTotal * 100)).toBeLessThanOrEqual(
      Math.round(amounts.subtotal * 100),
    );
  });
});

/** C-1: a bill's amounts fit their `numeric(12,2)` columns, or the bill is refused before any write. */
describe('computeInvoiceAmounts — the money columns hold every amount (C-1)', () => {
  it('takes a bill of exactly ₹9,999,999,999.99', () => {
    const amounts = computeInvoiceAmounts({
      lines: [line({ rate: 9_999_999_999.99, gstPercent: 0 })],
      overallDiscount: 0,
    });
    expect(amounts.total).toBe(9_999_999_999.99);
  });

  it('refuses one line whose quantity × rate runs past it (422 amount_too_large)', () => {
    expect(() =>
      computeInvoiceAmounts({
        lines: [line({ rate: 9_999_999_999.99, quantity: 999, gstPercent: 0 })],
        overallDiscount: 0,
      }),
    ).toThrow(expect.objectContaining({ statusCode: 422, reason: 'amount_too_large' }));
  });

  it('refuses lines that each fit but together do not', () => {
    expect(() =>
      computeInvoiceAmounts({
        lines: Array.from({ length: 50 }, () => line({ rate: 9_000_000_000, gstPercent: 0 })),
        overallDiscount: 0,
      }),
    ).toThrow(expect.objectContaining({ statusCode: 422 }));
  });

  it('refuses a line GST on top lifts past it', () => {
    expect(() =>
      computeInvoiceAmounts({
        lines: [line({ rate: 9_000_000_000, gstPercent: 18 })],
        overallDiscount: 0,
      }),
    ).toThrow(expect.objectContaining({ statusCode: 422 }));
  });
});

/**
 * Bug 185 (RC14): a line typed as its Final keeps that amount to the paisa — the line is priced as
 * if GST were inside `finalAmount`; the percent it shows is derived from it. A line without one is
 * priced exactly as before.
 */
describe('computeInvoiceAmounts — a line kept at its agreed final amount (bug 185)', () => {
  it('₹3,500 + 18% typed as ₹4,000 comes to ₹4,000.00, not ₹3,999.91', () => {
    const amounts = computeInvoiceAmounts({
      lines: [line({ rate: 3500, finalAmount: 4000 })],
      overallDiscount: 0,
    });
    const taxable = Math.round(400_000 / 1.18) / 100;
    expect(amounts.total).toBe(4000);
    expect(amounts.lines[0]).toMatchObject({
      amount: 4000,
      taxableAmount: taxable,
      gstAmount: Math.round((4000 - taxable) * 100) / 100,
      discountAmount: Math.round((3500 - taxable) * 100) / 100,
      discountPercent: 3.15,
    });
  });

  it('₹12,000 + 18% typed as ₹12,500 and ₹13,000 stay exact; a GST-inclusive line too', () => {
    for (const finalAmount of [12_500, 13_000]) {
      const amounts = computeInvoiceAmounts({
        lines: [line({ rate: 12_000, finalAmount })],
        overallDiscount: 0,
      });
      expect(amounts.total).toBe(finalAmount);
    }
    const inclusive = computeInvoiceAmounts({
      lines: [line({ rate: 6000, isGstInclusive: true, finalAmount: 5000 })],
      overallDiscount: 0,
    });
    expect([inclusive.total, inclusive.lines[0]?.discountAmount]).toEqual([5000, 1000]);
  });

  it('with an overall discount on top, the bill still adds up and the line takes its share', () => {
    const amounts = computeInvoiceAmounts({
      lines: [line({ rate: 3500, finalAmount: 4000 }), line({ rate: 1000 })],
      overallDiscount: 100,
    });
    const sum = amounts.lines.reduce((total, each) => total + Math.round(each.amount * 100), 0);
    expect(Math.round(amounts.total * 100)).toBe(sum);
    expect(amounts.lines[0]!.amount).toBeLessThan(4000);
  });

  it('a line without a final amount is priced exactly as before (regression)', () => {
    const before = computeInvoiceAmounts({
      lines: [line({ rate: 3500, discountPercent: 3.15 })],
      overallDiscount: 0,
    });
    const after = computeInvoiceAmounts({
      lines: [line({ rate: 3500, discountPercent: 3.15, finalAmount: null })],
      overallDiscount: 0,
    });
    expect(after).toEqual(before);
    expect(before.total).toBe(3999.91);
    expect(before.lines[0]?.discountPercent).toBe(3.15);
  });

  it("the full amount of a line is what it comes to with no discount — a final's ceiling", () => {
    expect(fullLineAmountOf(line({ rate: 3500 }))).toBe(4130);
    expect(fullLineAmountOf(line({ rate: 6000, isGstInclusive: true, quantity: 2 }))).toBe(12_000);
  });
});
