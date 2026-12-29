/**
 * A supplier credit as the API returns it (launch ROUTE #153, routes-final 11.C.6).
 *
 * @remarks
 * - **Notes:** money in rupees; `status` is `open` until `applied_amount` reaches `amount` (MD11);
 *   the names are the rules' `decorate`.
 */
export interface SupplierCreditOutput {
  id: string;
  supplier_id: string;
  supplier_name: string;
  medicine_id: string;
  medicine_name: string;
  medicine_batch_id: string;
  batch_number: string;
  /** Units — packs while `units_per_pack` is 1. */
  quantity: number;
  /** How many units made a pack when the stock went back. */
  units_per_pack: number;
  /** One unit's rate, to the paisa — for reading; `amount` is worked out from the pack's (MS18). */
  rate: number;
  amount: number;
  applied_amount: number;
  status: string;
  created_by_membership_id: string | null;
  created_at: string;
}
