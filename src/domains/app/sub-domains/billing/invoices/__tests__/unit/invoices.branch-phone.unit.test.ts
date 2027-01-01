import { describe, expect, it, vi } from 'vitest';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { attachBranchPhones } from '@/domains/app/sub-domains/billing/invoices/invoices.rules.js';

/**
 * `branch_phone` on a page of invoices (iteration fix-bill-print-branch-phone-2027-01-01-vufa, BP4,
 * BP5): one port call for every branch the page names, each invoice its own branch's phone, null
 * when no phone is read for its branch.
 */
describe('attachBranchPhones', () => {
  it('one read for the page; each bill its branch phone; null when none is read', async () => {
    const branchPhones = vi.fn(async () => new Map([['brn_vesu', '+919700000001']]));
    const context = {
      scope: { organizationPublicId: 'org_example' },
      organizationId: 7,
      ports: { branchPhones },
    } as unknown as BaseRecordWriteContext;
    const outputs: Record<string, unknown>[] = [
      { id: 'invc_one', branch_id: 'brn_vesu' },
      { id: 'invc_two', branch_id: 'brn_adajan' },
      { id: 'invc_three', branch_id: 'brn_vesu' },
    ];

    await attachBranchPhones({ outputs, context });

    expect(branchPhones).toHaveBeenCalledTimes(1);
    expect(branchPhones).toHaveBeenCalledWith({
      scope: context.scope,
      organizationId: 7,
      branchPublicIds: ['brn_vesu', 'brn_adajan'],
    });
    expect(outputs.map((output) => output.branch_phone)).toEqual([
      '+919700000001',
      null,
      '+919700000001',
    ]);
  });
});
