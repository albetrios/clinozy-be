import { describe, expect, it } from 'vitest';
import { collectionResponse } from '@/domains/app/base-record.controller.js';
import { BaseRecordCollectionPage } from '@/domains/app/base-record.types.js';

/**
 * Bug 211: a collection view may answer `meta` fields beside its rows (the dues' `summary`); every
 * other collection view (day counts, slots, the GST summary) answers exactly as before.
 */
describe('collectionResponse', () => {
  it('answers a plain result as before — only request_id in meta', () => {
    const counts = [{ day: '2027-01-01', count: 3 }];
    expect(collectionResponse({ result: counts, request_id: 'request' })).toEqual({
      data: counts,
      meta: { request_id: 'request' },
    });
  });

  it("puts a page's meta beside request_id, its rows as data", () => {
    const page = new BaseRecordCollectionPage({
      data: [{ contact: { id: 'ctc_a' } }],
      meta: { summary: { customer_count: 106, due_total: 10800 } },
    });
    expect(collectionResponse({ result: page, request_id: 'request' })).toEqual({
      data: [{ contact: { id: 'ctc_a' } }],
      meta: { summary: { customer_count: 106, due_total: 10800 }, request_id: 'request' },
    });
  });

  it('never lets a page replace request_id', () => {
    const page = new BaseRecordCollectionPage({ data: [], meta: { request_id: 'forged' } });
    expect(collectionResponse({ result: page, request_id: 'request' }).meta.request_id).toBe(
      'request',
    );
  });
});
