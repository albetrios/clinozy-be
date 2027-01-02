import { describe, expect, it } from 'vitest';
import { ValidationError } from '@/shared/errors/index.js';
import {
  validateCreateInvoice,
  validatePreviewInvoiceChange,
  validateUpdateInvoice,
} from '@/domains/app/sub-domains/billing/invoices/invoices.validator.js';

const BRANCH = 'brn_k7x9m2pqr4w8n1v3a1b2c';
const OFFERING = 'off_k7x9m2pqr4w8n1v3a1b2c';
const LINE = 'invi_k7x9m2pqr4w8n1v3a1b2c';

/** A new bill of one line with the given extra line fields. */
const bill = (line: Record<string, unknown>) => ({
  branch_id: BRANCH,
  items: [{ offering_id: OFFERING, quantity: 1, ...line }],
});

/**
 * A bill line's description (feat-bill-line-description BD1, BD4): optional free text, trimmed,
 * 1–280; `null` clears it, omitted keeps a kept line's.
 */
describe("invoices.validator — a line's description", () => {
  it('takes it trimmed, up to 280', () => {
    const input = validateCreateInvoice(bill({ description: '  LHR Axilla 10 sessions =10*550 ' }));
    expect(input.items[0]?.description).toBe('LHR Axilla 10 sessions =10*550');
    expect(
      validateCreateInvoice(bill({ description: 'x'.repeat(280) })).items[0]?.description,
    ).toHaveLength(280);
  });

  it('leaves it out when not sent, and takes null', () => {
    expect(validateCreateInvoice(bill({})).items[0]?.description).toBeUndefined();
    const change = validateUpdateInvoice({ items: [{ id: LINE, quantity: 1, description: null }] });
    expect(change.items?.[0]?.description).toBeNull();
  });

  it('refuses more than 280 and empty text', () => {
    for (const description of ['x'.repeat(281), '   ']) {
      expect(() => validateCreateInvoice(bill({ description }))).toThrow(ValidationError);
      expect(() =>
        validatePreviewInvoiceChange({ items: [{ id: LINE, quantity: 1, description }] }),
      ).toThrow(ValidationError);
    }
  });
});

/**
 * Bug 185 (RC14): a line may be sent as its agreed `final_amount` — money, never negative — but not
 * together with a `discount_percent`; on a change `null` clears it.
 */
describe("invoices.validator — a line's final amount (bug 185)", () => {
  it('takes a final amount alone, and null on a change', () => {
    expect(validateCreateInvoice(bill({ final_amount: 4000 })).items[0]?.final_amount).toBe(4000);
    const change = validateUpdateInvoice({
      items: [{ id: LINE, quantity: 1, final_amount: null, discount_percent: 5 }],
    });
    expect(change.items?.[0]?.final_amount).toBeNull();
  });

  it('refuses it with a discount_percent, negative, or past the paisa', () => {
    for (const line of [
      { final_amount: 4000, discount_percent: 3.15 },
      { final_amount: -1 },
      { final_amount: 4000.001 },
    ]) {
      expect(() => validateCreateInvoice(bill(line))).toThrow(ValidationError);
    }
    expect(() =>
      validateUpdateInvoice({
        items: [{ id: LINE, quantity: 1, final_amount: 4000, discount_percent: 0 }],
      }),
    ).toThrow(ValidationError);
  });
});
