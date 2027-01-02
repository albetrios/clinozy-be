import { describe, expect, it, vi } from 'vitest';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { linesWithLiveMedicines } from '@/domains/app/sub-domains/patients/patient-prescriptions/patient-prescriptions.rules.js';
import { ValidationError } from '@/shared/errors/index.js';

const LIVE = 'med_livelivelivelivelivel';
const DELETED = 'med_deleteddeleteddelete';
const FOREIGN = 'med_foreignforeignforeign';
const PURGED = 'med_purgedpurgedpurgedpu';

/** The organization's medicines: live ones, and soft-deleted ones read only with `includeDeleted`. */
vi.mock('@/domains/app/base-record.repository.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/domains/app/base-record.repository.js')>()),
  resolveRecordIds: vi.fn(
    async (options: { publicIds: readonly string[]; includeDeleted?: boolean }) =>
      new Map(
        options.publicIds
          .filter((id) => id === LIVE || (options.includeDeleted === true && id === DELETED))
          .map((id) => [id, 1]),
      ),
  ),
}));

const context = { organizationId: 3 } as unknown as BaseRecordWriteContext;

/**
 * Bug #97: a line whose store medicine was deleted since the screen read it saves as an outside
 * line (its name and remarks kept), a live one stays linked, and another clinic's id is refused.
 */
describe('linesWithLiveMedicines', () => {
  it('turns a deleted medicine of the organization into an outside line, keeping what was written', async () => {
    const items = await linesWithLiveMedicines({
      items: [
        { medicine_name: 'Adapalene', medicine_id: DELETED, dose_night: 1, remarks: 'thin' },
        { medicine_name: 'Clindamycin', medicine_id: LIVE },
        { medicine_name: 'Sunscreen' },
      ],
      context,
    });
    expect(items).toEqual([
      { medicine_name: 'Adapalene', medicine_id: null, dose_night: 1, remarks: 'thin' },
      { medicine_name: 'Clindamycin', medicine_id: LIVE },
      { medicine_name: 'Sunscreen' },
    ]);
  });

  it("refuses another clinic's medicine with a 400 on items naming the line", async () => {
    await expect(
      linesWithLiveMedicines({
        items: [
          { medicine_name: 'Clindamycin', medicine_id: LIVE },
          { medicine_name: 'Azelaic', medicine_id: FOREIGN },
        ],
        context,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('turns outside a saved line whose medicine is gone altogether, but refuses one more of it', async () => {
    const kept = [{ medicine_name: 'Old', medicine_id: PURGED }];
    await expect(
      linesWithLiveMedicines({
        items: [{ medicine_name: 'Old', medicine_id: PURGED }],
        kept,
        context,
      }),
    ).resolves.toEqual([{ medicine_name: 'Old', medicine_id: null }]);
    await expect(
      linesWithLiveMedicines({
        items: [
          { medicine_name: 'Old', medicine_id: PURGED },
          { medicine_name: 'Old', medicine_id: PURGED },
        ],
        kept,
        context,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
