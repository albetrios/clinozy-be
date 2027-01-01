import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestApp } from '@/tests/helpers/test-app.js';
import { cleanupDatabase } from '@/tests/helpers/test-database.js';
import { operatorQuery } from '@/tests/helpers/operator-database.js';
import { BranchesService } from '@/domains/app/sub-domains/branches/branches.service.js';
import {
  type AppFixture,
  createAppFixture,
} from '@/domains/app/__tests__/factories/app-fixture.factory.js';
import { AppFlow } from '@/domains/app/__tests__/factories/app-flow.factory.js';

/**
 * Every invoice carries its own branch's phone (iteration fix-bill-print-branch-phone-2027-01-01-vufa,
 * bug 76, BP2 – BP7): a bill printed by someone who works at another branch, or after its branch
 * closed, reads the phone of the bill's branch, with no second read. The fixture's members work at
 * Vesu; the Admin holds `branch:read`, so reads the bills of Adajan without working there. One read
 * of the branches per page, whatever the number of bills and branches.
 */
describe('Invoices carry their branch phone (bug 76)', () => {
  const S = String(Date.now());
  const VESU_PHONE = `+9197${S.slice(-8)}`;
  const ADAJAN_PHONE = `+9198${S.slice(-8)}`;
  /** Every key an invoice answers with — `branch_phone` the only thing it says of the branch beyond its id and GSTIN. */
  const INVOICE_KEYS = [
    'branch_id',
    'branch_phone',
    'contact',
    'created_at',
    'created_by_membership_id',
    'discount_total',
    'due_amount',
    'financial_year',
    'gst_number',
    'gst_total',
    'id',
    'invoice_date',
    'invoice_number',
    'invoice_sequence',
    'is_settled',
    'items',
    'member_ids',
    'overall_discount',
    'paid_amount',
    'patient_id',
    'patient_prescription_id',
    'payment_status',
    'refunded_amount',
    'remark',
    'subtotal',
    'taxable_total',
    'total',
    'type',
    'updated_at',
  ].join(',');

  let app: FastifyInstance;
  let fixture: AppFixture;
  let owner: AppFlow;
  let admin: AppFlow;
  let vesu = '';
  let adajan = '';
  let contact = '';
  let offering = '';

  /** A one-line bill at `branch`, as the Owner; its id. */
  async function bill(branch: string): Promise<string> {
    await owner.expect(200, `a bill at ${branch}`, 'POST', '/app/invoices', {
      branch_id: branch,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    });
    return owner.last('.data.id');
  }

  /** Each bill of the contact on one page as `flow` lists it: `id=branch_phone`, sorted. */
  async function listed(flow: AppFlow): Promise<string> {
    await flow.expect(200, 'the list', 'GET', `/app/invoices?contact_id=${contact}&limit=100`);
    return flow.last('[.data[] | "\\(.id)=\\(.branch_phone)"] | sort | join(",")');
  }

  beforeAll(async () => {
    ({ app } = await createTestApp());
    await cleanupDatabase();
    fixture = await createAppFixture(app);
    owner = new AppFlow(app, fixture).as('owner');
    admin = new AppFlow(app, fixture).as('admin');
    ({ vesu, adajan } = fixture.branches);
    await operatorQuery`UPDATE app.branches SET phone = ${VESU_PHONE} WHERE public_id = ${vesu}`;
    await operatorQuery`UPDATE app.branches SET phone = ${ADAJAN_PHONE} WHERE public_id = ${adajan}`;
    await owner.expect(200, 'a contact', 'POST', '/app/contacts', {
      first_name: 'Rekha',
      last_name: `p${S}`,
      phones: [{ phone: `+916${S.slice(-7)}76`, is_primary: true }],
    });
    contact = owner.last('.data.id');
    await owner.expect(200, "Rekha's file", 'POST', '/app/patients', {
      contact_id: contact,
      home_branch_id: vesu,
    });
    await owner.expect(200, 'an offering', 'POST', '/app/offerings', {
      name: `Peel ${S}`,
      category: 'treatment',
      price: 800,
      gst_percent: 0,
    });
    offering = owner.last('.data.id');
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await operatorQuery`UPDATE app.branches SET is_active = true WHERE public_id = ${adajan}`;
    await app.close();
  });

  it('every route that answers an invoice carries its own branch phone, and nothing else of the branch', async () => {
    const adajanBill = await bill(adajan);
    owner.expectValue('the new bill', '.data.branch_phone', ADAJAN_PHONE);
    owner.expectValue('only the phone is added', '.data | keys | join(",")', INVOICE_KEYS);

    // A retry with the same key is the stored answer: the same bill, still with its phone.
    const replayKey = `branch-phone-replay-${S}`;
    const replayBody = {
      branch_id: adajan,
      contact_id: contact,
      items: [{ offering_id: offering, quantity: 1 }],
    };
    await owner.expect(200, 'a bill', 'POST', '/app/invoices', replayBody, {
      idempotencyKey: replayKey,
    });
    const firstId = owner.last('.data.id');
    await owner.expect(200, 'the retry', 'POST', '/app/invoices', replayBody, {
      idempotencyKey: replayKey,
    });
    owner.expectValue('the retry is the same bill, not a second', '.data.id', firstId);
    owner.expectValue('the retry keeps the phone', '.data.branch_phone', ADAJAN_PHONE);

    await owner.expect(200, 'a change', 'PATCH', `/app/invoices/${adajanBill}`, {
      remark: 'printed again',
    });
    owner.expectValue('the changed bill', '.data.branch_phone', ADAJAN_PHONE);

    const spare = await bill(adajan);
    await owner.expect(204, 'a delete', 'DELETE', `/app/invoices/${spare}?reason=mistake`);
    await owner.expect(200, 'the restore', 'POST', `/app/invoices/${spare}/restore`);
    owner.expectValue('the restored bill', '.data.branch_phone', ADAJAN_PHONE);

    await owner.expect(200, 'the download', 'GET', `/app/invoices/exports?contact_id=${contact}`);
    expect
      .soft(owner.last('.data.content | split("\\n") | .[0] | split(",") | index("branch_phone")'))
      .not.toBe('null');
    expect.soft(owner.last('.data.content')).toContain(ADAJAN_PHONE);
  });

  it("a member of another branch reads the bill's branch phone, in the detail and the list", async () => {
    const adajanBill = await bill(adajan);
    await admin.expect(200, 'the print', 'GET', `/app/invoices/${adajanBill}`);
    admin.expectValue('the detail: Adajan, not Vesu', '.data.branch_phone', ADAJAN_PHONE);
    expect.soft(await listed(admin), 'the list').toContain(`${adajanBill}=${ADAJAN_PHONE}`);
  });

  it('one read of the branches per page, for every branch the page names', async () => {
    const vesuBill = await bill(vesu);
    const adajanBill = await bill(adajan);
    const reads = vi.spyOn(BranchesService.prototype, 'findPhones');
    const page = await listed(admin);
    expect.soft(page, 'Vesu').toContain(`${vesuBill}=${VESU_PHONE}`);
    expect.soft(page, 'Adajan').toContain(`${adajanBill}=${ADAJAN_PHONE}`);
    expect(reads, 'one read for the whole page').toHaveBeenCalledTimes(1);
    const [{ branchPublicIds }] = reads.mock.calls[0] ?? [{ branchPublicIds: [] }];
    expect([...branchPublicIds].sort(), 'both branches in the one read').toEqual(
      [vesu, adajan].sort(),
    );
  });

  it('a closed branch: the bill still prints its phone, for the Owner and a member of another branch', async () => {
    const adajanBill = await bill(adajan);
    await owner.expect(200, 'Adajan closes', 'PATCH', `/app/branches/${adajan}`, {
      is_active: false,
    });
    try {
      for (const flow of [owner, admin]) {
        await flow.expect(200, 'the print', 'GET', `/app/invoices/${adajanBill}`);
        flow.expectValue('the closed branch’s phone', '.data.branch_phone', ADAJAN_PHONE);
        expect.soft(await listed(flow), 'the list').toContain(`${adajanBill}=${ADAJAN_PHONE}`);
      }
    } finally {
      await operatorQuery`UPDATE app.branches SET is_active = true WHERE public_id = ${adajan}`;
    }
  });
});
