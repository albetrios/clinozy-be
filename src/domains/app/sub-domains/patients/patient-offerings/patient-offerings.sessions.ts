import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { InvoiceCreditNotesRepository } from '@/domains/app/sub-domains/billing/invoice-credit-notes/invoice-credit-notes.repository.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import { PATIENT_OFFERING_SESSIONS_MAX } from './patient-offerings.constants.js';
import { PatientOfferingsRepository } from './patient-offerings.repository.js';

const creditNotesRepository = new InvoiceCreditNotesRepository();
const patientOfferingsRepository = new PatientOfferingsRepository();

/** What a refund body's `cancel_sessions` names: a package (public id) and how many of its sessions. */
export interface CancelSessionsInput {
  patient_offering_id: string;
  sessions: number;
}

/** The credit note columns that keep which package a refund cancelled sessions of, and how many. */
export interface CreditNoteSessionsColumns {
  patient_offering_id: number;
  sessions_cancelled: number;
}

/**
 * Bug 145 (RC7): the credit note columns for a refund's `cancel_sessions` — the package must be
 * one an invoice line of the refunded bill sold, else a 400 on `cancel_sessions.patient_offering_id`.
 * None sent → null (the sessions are kept).
 *
 * @remarks
 * - **Algorithm:** one read of the package through its invoice line; the sessions move only when
 *   the note is written ({@link moveCreditNoteSessions}), in the same transaction.
 * - **Failure modes:** `ValidationError` on `cancel_sessions.patient_offering_id`.
 */
export async function creditNoteSessionsOf(options: {
  cancel: CancelSessionsInput | undefined;
  invoiceId: number;
  context: BaseRecordWriteContext;
}): Promise<CreditNoteSessionsColumns | null> {
  const { cancel, context } = options;
  if (cancel === undefined) return null;
  const id = await patientOfferingsRepository.findIdOnInvoice({
    publicId: cancel.patient_offering_id,
    invoiceId: options.invoiceId,
    organizationId: context.organizationId,
  });
  if (id === null) {
    throw fieldValidationError({
      field: 'cancel_sessions.patient_offering_id',
      messageKey: 'errors:validation.cancelSessionsOtherInvoice',
    });
  }
  return { patient_offering_id: id, sessions_cancelled: cancel.sessions };
}

/**
 * Bug 145 (RC6): a credit note's cancelled sessions follow its money — `sign` 1 when the note
 * counts (written, restored, its reversal deleted): the package's `sessions_total` goes down and
 * `sessions_cancelled` up; −1 when its money is taken back (its refund deleted or reversed): they
 * come back. A note that cancelled none, or whose package is gone, moves nothing.
 *
 * @remarks
 * - **Algorithm:** the package row is read `FOR UPDATE` (after the bill the caller locked — the
 *   order an invoice edit takes), then one guarded update
 *   ({@link PatientOfferingsRepository.moveCancelledSessions}); a session spent at the same moment
 *   runs before or after it, so the count never goes negative.
 * - **Failure modes:** `ConflictError` `sessions_in_use` — more sessions than are left (used since
 *   the screen was read, or used before the refund is brought back); `sessions_over_limit` —
 *   giving them back would pass 999 (only a package raised before that rule, B5b).
 */
export async function moveCreditNoteSessions(options: {
  creditNoteId: number;
  sign: 1 | -1;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { context } = options;
  const note = await creditNotesRepository.findById(options.creditNoteId, { includeDeleted: true });
  const sessions = Number(note?.sessions_cancelled ?? 0);
  if (typeof note?.patient_offering_id !== 'number' || sessions === 0) return;
  const held = await patientOfferingsRepository.findById(note.patient_offering_id, {
    forUpdate: true,
    includeDeleted: true,
  });
  if (!held) return;
  const moved = await patientOfferingsRepository.moveCancelledSessions({
    id: held.id,
    sessions: options.sign * sessions,
    userId: context.userId,
  });
  if (moved) return;
  const total = Number(held.sessions_total);
  if (options.sign === -1 && total + sessions > PATIENT_OFFERING_SESSIONS_MAX) {
    // Only rows from before the 999 rule (B5b): every write now leaves room to give them back
    throw new ConflictError('errors:patientOfferingSessionsOverLimit', {
      count: sessions,
      most: Math.max(0, PATIENT_OFFERING_SESSIONS_MAX - sessions),
    }).withReason('sessions_over_limit');
  }
  const used = Number(held.sessions_used);
  throw new ConflictError('errors:patientOfferingSessionsInUse', {
    count: used,
    used,
    left: Math.max(0, total - used),
  }).withReason('sessions_in_use');
}
