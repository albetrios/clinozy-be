import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  EXPORT_AUTHED_RATE_LIMIT,
  ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
} from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { MedicalSalesService } from './medical-sales.service.js';
import { createMedicalSalesController } from './medical-sales.controller.js';
import {
  CreateMedicalSaleDto,
  ReturnMedicalSaleDto,
  UndoMedicalSaleReturnDto,
  listMedicalSalesQueryDto,
  medicalSaleDuesQueryDto,
  medicalSaleReturnParamsDto,
  medicalSalesIdParamsDto,
  voidMedicalSaleQueryDto,
} from './medical-sales.dto.js';

/** The by-id routes' path params. */
type MedicalSaleParams = { Params: { medical_sale_id: string } };
/** The "Undo return" route's path params (RC9). */
type MedicalSaleReturnParams = {
  Params: { medical_sale_id: string; medical_sale_return_id: string };
};

/** What the list and its CSV say about the query. */
const LIST_QUERY_TEXT =
  "`q` searches the number (`S-983`), the buyer's name or phone and the medicines' names; filters `status` (unpaid, paid, returned, voided) and `branch_id` (several, comma-separated), `contact_id`, `medicine_id`, `patient_prescription_id`, the created range (`created_from`, `created_to` — the latter exclusive); sort `sold_at` (default, newest first), `sale_number`, `total` or `contact_name` (the buyer's name, A–Z). Another branch's sales only with branch:read.";

/** Registers the `medical-sales` routes (prefix `/api/v1/app`) — routes-final 11.H, routes 44–52. */
export function medicalSalesRoutes(service: MedicalSalesService): FastifyPluginAsync {
  const controller = createMedicalSalesController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/medical-sales',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List medical sales',
          description: `Returns one page of the store's sales — the Sales tab — each with its buyer, \`status\`, invoice, lines (one per batch drawn), returns and margin. ${LIST_QUERY_TEXT} Requires medicine:read.`,
          tags: ['Medical store'],
          querystring: listMedicalSalesQueryDto,
        },
      },
      controller.list,
    );
    zodApplication.get(
      '/medical-sales/exports',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_EXPORT)],
        ...EXPORT_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Export medical sales',
          description: `The sales CSV (\`medical-sales-YYYY-MM-DD.csv\`, up to 5,000 rows — \`is_truncated\` when more matched), with the list's filters and sort. ${LIST_QUERY_TEXT} Each download is audited (who, the filters, the row count); at most 5 per 5 minutes per member and 2 at a time per clinic, else a 429 with Retry-After (B1-3, D-4). Requires medicine:export and medicine:read.`,
          tags: ['Medical store'],
          querystring: listMedicalSalesQueryDto,
        },
      },
      controller.export,
    );
    zodApplication.get(
      '/medical-sales/dues',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List who owes on medical sales',
          description:
            "\"Send payment reminders\": one row per buyer with unpaid sales (the Sales tab's Unpaid: live, never returned, money still due — a returned sale owes nothing) — the `contact` (`id`, `name`, `primary_phone`), its `patient_id`, `due_total`, `sale_count` and those `sales` (`id`, `sale_number`, `due_amount`, `sold_at`, oldest first), `oldest_sold_at` — largest `due_total` first. `q` searches the buyer's name or phone (or a sale number, `S-983`); the created range (`created_from`, `created_to` — the latter exclusive) and `branch_id` (several, comma-separated) narrow it as the Sales tab does; `limit` 1–100 (default 25) — one answer, no cursor; `meta.summary` (`customer_count`, `due_total`) counts every buyer the filters and the caller's branches match, beyond `limit`, read with the rows in one statement. The app sends nothing itself — the reminders go out from the user's own phone. Another branch's sales only with branch:read. Requires medicine:read.",
          tags: ['Medical store'],
          querystring: medicalSaleDuesQueryDto,
        },
      },
      controller.collectionView('dues'),
    );
    zodApplication.post(
      '/medical-sales',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Create a medical sale',
          description:
            "\"Create medical invoice\": `branch_id*` (one of yours — its invoice keeps the branch's `gst_number` as it is now, for every reprint), `contact_id*` (the buyer — a patient's, a lead's or anyone's), `items*` (1–50: `medicine_id*` — each once, a live medicine — `quantity*` (units: packs, or loose strips or tablets when the medicine's `units_per_pack` is above 1), `discount_percent` on every pack — unless sent, the medicine's near-expiry discount on packs whose month ends within 90 days and none on the others — or `final_amount`, the amount agreed for the medicine with GST inside, shared across the batch lines in proportion to their MRP so they add up to it to the paisa (not with `discount_percent`, above its full price — a 400 on `items/<n>`, bug 185)); optional `overall_discount`, `member_ids` (\"Prescribed by\", up to 10 active members), `patient_prescription_id` (an approved prescription of the buyer's patient file — a 400 otherwise; one a live sale already fills is a 409 `prescription_filled`), `remark`, `payment` (\"Paid now\": `splits*`, `paid_at` — needs payment:create, a 403 otherwise; on a closed day a 409 `day_closed`). Each medicine is taken from its unexpired batches, earliest expiry first — too little is a 409 `not_enough_stock` — and the `medical` invoice is written with one line per batch, at that batch's MRP (the medicine's when the batch has none) with GST inside — a loose unit at the MRP over `units_per_pack`, rounded down to the paisa — each line with the medicine's pack label (`pack_size`) and `hsn_code`. A sale is never edited. Requires medicine:create.",
          tags: ['Medical store'],
          body: CreateMedicalSaleDto,
        },
      },
      controller.create,
    );
    zodApplication.get<MedicalSaleParams>(
      '/medical-sales/:medical_sale_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get a medical sale',
          description:
            "Returns one sale — the Sale drawer — with its invoice, lines, returns and margin. A return's `refund_mode` and `refund_splits` are read from its refund payment as it is now (a mode changed on the payment shows here; a split refund shows its largest mode), `credit` and `[]` for store credit. Another branch's is a 404 without branch:read. Requires medicine:read.",
          tags: ['Medical store'],
          params: medicalSalesIdParamsDto,
        },
      },
      controller.get,
    );
    zodApplication.delete<MedicalSaleParams>(
      '/medical-sales/:medical_sale_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_DELETE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Void a medical sale',
          description:
            'Voids a sale with nothing paid and nothing returned — something paid (or credited) is a 409 `sale_has_payments`, a return a 409 `sale_has_returns` — with why: `reason` (billed_by_mistake, wrong_items, customer_changed_mind, other) and a `note`, required for other. Each line goes back into its batch — a medicine deleted since comes back with it, a 409 `record_restore_conflict` when another one has its name — and the invoice is deleted. Undo with restore at any time — a financial record is never purged (G2-4). Requires medicine:delete.',
          tags: ['Medical store'],
          params: medicalSalesIdParamsDto,
          querystring: voidMedicalSaleQueryDto,
        },
      },
      controller.remove,
    );
    zodApplication.post<MedicalSaleParams>(
      '/medical-sales/:medical_sale_id/restore',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.MEDICINE_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Undo a medical sale void',
          description:
            'Undoes a void: the lines are taken again from the same batches (no longer there is a 409 `not_enough_stock`) and the invoice comes back. A live one is a 409 `record_not_deleted`; its prescription filled meanwhile a 409 `prescription_filled`. Requires medicine:delete.',
          tags: ['Medical store'],
          params: medicalSalesIdParamsDto,
        },
      },
      controller.restore,
    );
    zodApplication.post<MedicalSaleParams>(
      '/medical-sales/:medical_sale_id/returns',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Return from patient',
          description:
            "On a sale paid in full (money still due is a 409 `sale_not_paid`): `items*` (1–50: `invoice_item_id*`, `quantity*` up to what is left of the line — a 400 `items` otherwise), `reason*` (unused, reaction, doctor_changed, wrong_item, damaged), `refund_mode*` (cash, upi, card, or credit — kept as store credit); optional `note`. The refund is the returned lines' share of their amounts, the last packs of a line taking what is left of it to the paisa — a credit note on the invoice with its refund payment on the sale's branch, today (a closed day is a 409 `day_closed`); as store credit, the credit note alone and an open `give` pending credit for the customer, named by the return's `pending_credit_id` (MD33). Packs given free alone give nothing back: neither is written, and the return's `invoice_credit_note_id` is null. One return at a time per sale; more than the sale can still give back is a 409 `more_than_paid`. Unused, doctor_changed and wrong_item packs go back into their batch — a medicine deleted since comes back with them, a 409 `record_restore_conflict` when another one has its name; reaction and damaged are written off. Answers with the sale. Requires payment:delete — money given back, as every refund (D83, MD23); without it a 403 `missing_permission`.",
          tags: ['Medical store'],
          params: medicalSalesIdParamsDto,
          body: ReturnMedicalSaleDto,
        },
      },
      controller.transition('returns'),
    );
    zodApplication.post<MedicalSaleReturnParams>(
      '/medical-sales/:medical_sale_id/returns/:medical_sale_return_id/undo',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Undo a return from patient',
          description:
            "Takes a return back whole, in one step (RC9): `reason*` (mistake, wrong_mode, wrong_items, other) and a `note`, required for other. Its restocked packs leave their batches again (sold since is a 409 `not_enough_stock`); its refund is deleted on its day while that day is open, or reversed today when it is closed — a closed day never changes (today closed is a 409 `day_closed`); a store-credit return's pending credit goes with it while none of it is used (else a 409 `credit_settled`). The sale is paid again and its lines can be returned again; the return stays on the sale, marked with `undone_at` and `undo_reason`, and no total counts it. A return already undone is a 409 `return_undone`; another sale's return a 404. A refund of a return is never deleted, reversed or restored on its own — a 409 `refund_of_return` sends here. Answers with the sale. Requires payment:delete — money taken back, as every refund (D83).",
          tags: ['Medical store'],
          params: medicalSaleReturnParamsDto,
          body: UndoMedicalSaleReturnDto,
        },
      },
      controller.undoReturn,
    );
  };
}
