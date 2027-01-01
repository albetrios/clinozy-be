/**
 * A credit note as the API returns it (launch ROUTE #136, routes-final 8.B.6): an invoice's refund
 * document.
 *
 * @remarks
 * - **Notes:** `payment_id` is its refund payment, written with it (B16); never edited.
 *   `patient_offering_id` / `sessions_cancelled`: the package whose sessions the refund cancelled,
 *   and how many (bug 145; null / 0 when none).
 */
export interface InvoiceCreditNoteOutput {
  id: string;
  credit_note_number: number;
  invoice_id: string;
  amount: number;
  reason: string;
  patient_offering_id: string | null;
  sessions_cancelled: number;
  payment_id: string | null;
  created_at: string;
  updated_at: string;
}
