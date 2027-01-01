import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  EXPORT_AUTHED_RATE_LIMIT,
  ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
} from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { requireOrganizationPermission } from '@/shared/utils/auth/authorization.util.js';
import { recordDeleteQuerySchema } from '@/shared/utils/validation/record-fields.util.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import type { PaymentsService } from './payments.service.js';
import { createPaymentsController } from './payments.controller.js';
import {
  CreatePaymentDto,
  ReversePaymentDto,
  UpdatePaymentDto,
  UseAdvanceOnBillDto,
  listPaymentEditsQueryDto,
  listPaymentsQueryDto,
  paymentsIdParamsDto,
} from './payments.dto.js';

/** The by-id routes' path params. */
type PaymentParams = { Params: { payment_id: string } };

/** What the ledger and its export say about their filters. */
const LIST_FILTERS =
  "`q` is the payee, the billed contact (a name, phone or contact number) or the number (`PAY-12`); filters `direction`, `kind` (several, comma-separated), `mode` (several — has that split), `branch_id` (several), `contact_id`, `patient_id` (the patient file's contact), `invoice_id`, `pending_credit_id`, `stock_purchase_id`, `medical_purchase_order_id`, `expense_category` (several), `paid_date_from` / `paid_date_to` (the organization's days, inclusive), `is_settled` (its day is closed), `is_advance=true` (the advances with something left to use, bug 151), the created range; sort `paid_at` (default, newest first), `created_at` or `amount`. Another branch's payments only with branch:read (B4).";

/**
 * Registers the `payments` routes (prefix `/api/v1/app`) — routes-final 8.C, routes 12–20.
 */
export function paymentsRoutes(service: PaymentsService): FastifyPluginAsync {
  const controller = createPaymentsController(service);

  return async (app) => {
    const zodApplication = app.withTypeProvider<ZodTypeProvider>();
    zodApplication.get(
      '/payments',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'List payments',
          description: `Returns one page of the ledger — the organization's money in and out — each with its \`splits\`, the \`contact\` and \`patient_id\`, what it points at with the numbers the ledger's sub-line shows (\`invoice\` — \`invoice_sequence\`, \`invoice_number\`, \`type\`, \`due_amount\`; \`invoice_credit_note_number\`; \`pending_credit_number\`; \`stock_purchase\` and \`medical_purchase_order\` — their numbers and bill numbers), \`medical_sale_id\` and \`medical_sale_return_id\` (the medical sale and medicine return a return's refund — or its reversal — belongs to; null for any other payment), \`created_by_membership_id\` (who recorded it), \`is_settled\`, \`reversed_by_payment_id\`, \`edit_count\`, \`last_edit\`, \`advance_left\` (what is left of an advance — a receipt with no bill — to use on a bill; null for any other payment) and \`advance_payment_id\` (the advance a use-on-bill receipt draws from, bug 151). \`meta.covers_every_branch\` says whether the list is over every branch of the clinic, closed ones included — false when the caller sees some branches only, or \`branch_id\` leaves one out, or a filter names no record here. ${LIST_FILTERS} Requires payment:read.`,
          tags: ['Payment'],
          querystring: listPaymentsQueryDto,
        },
      },
      controller.list,
    );
    zodApplication.get(
      '/payments/exports',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_EXPORT)],
        ...EXPORT_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Export payments',
          description: `Returns the payments the same filters and sort as the ledger would, as a CSV (\`payments-YYYY-MM-DD.csv\`, up to 5,000 rows; \`is_truncated\` when there are more). ${LIST_FILTERS} Each download is audited (who, the filters, the row count); at most 5 per 5 minutes per member and 2 at a time per clinic, else a 429 with Retry-After (B1-3, D-4). Requires payment:export and payment:read.`,
          tags: ['Payment'],
          querystring: listPaymentsQueryDto,
        },
      },
      controller.export,
    );
    zodApplication.post(
      '/payments',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Receive or pay',
          description:
            "Records money in or out: `kind*` (`receipt` · `money_back` received; `expense` · `supplier_bill` paid — the kind fixes `direction`; refunds and reversals have their own routes), `branch_id*` (one of yours), `splits*` (1–3 of cash · UPI · card, each once and more than 0 — `amount` is their total; `credit` only through a pending credit, a 400 `splits`); optional `paid_at` (default now — its day at the branch must be open, a 409 `day_closed`), `contact_id` (required for a receipt — a 400), `invoice_id` (a receipt's — that invoice's contact, at most its due: a 400 `contact_id` / a 409 `more_than_due`), `stock_purchase_id` or `medical_purchase_order_id` (a supplier bill's stock purchase or received medical order — one of them; another kind, a 400; over its due, a 409 `more_than_due`), `payee_name` (required for an expense or a supplier bill), `expense_category` (required for an expense, only there), `reference` (≤ 60), `note` (≤ 280), `attachment_keys` (up to 5 confirmed uploads). A receipt without an invoice is an advance. The invoice's or the purchase's paid amount moves in the same transaction; a `system` entry joins the contact's activity. Requires payment:create.",
          tags: ['Payment'],
          body: CreatePaymentDto,
        },
      },
      controller.create,
    );
    zodApplication.get<PaymentParams>(
      '/payments/:payment_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Get a payment',
          description:
            "Returns one payment with its splits, contact, links (a return's refund or its reversal names its `medical_sale_id` and `medical_sale_return_id`), `is_settled`, reversal and edits, `advance_left` and `advance_payment_id` (bug 151). Another branch's without branch:read is a 404. Requires payment:read.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
        },
      },
      controller.get,
    );
    zodApplication.patch<PaymentParams>(
      '/payments/:payment_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_UPDATE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Change a payment',
          description:
            "Changes a payment on an open day — its day and the new `paid_at`'s must be open (a 409 `day_closed`), and not one a live reversal undid (a 409 `already_reversed` — delete the reversal first): any of `splits`, `paid_at`, `contact_id`, `invoice_id`, `stock_purchase_id`, `medical_purchase_order_id`, `payee_name`, `expense_category`, `reference`, `note`, `attachment_keys`, checked as on create. A refund's, reversal's or pending credit's payment keeps its amount, its credit split, its contact, its invoice and its purchase (a 400). The kind, direction and branch never change. The invoice's or the purchase's paid amount moves by the difference (a 409 `more_than_due`; a medical order lowered takes its supplier's open credits at once, and raised takes them back first, RC18); a medicine return's refund may change its modes at the same amount; the changed fields are recorded (`GET …/edits`, B20). An advance already used (bug 151) keeps its contact, stays with no bill and never drops below what is used (a 409 `advance_used`). Money owed again to a deleted supplier or vendor brings them back — a 409 `record_restore_conflict` when another live one took the name. Send `expected_updated_at` and a save over a newer change is a 409 `record_changed`. Requires payment:update.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
          body: UpdatePaymentDto,
        },
      },
      controller.update,
    );
    zodApplication.get<PaymentParams>(
      '/payments/:payment_id/edits',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_READ)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: "List a payment's changes",
          description:
            "Returns one page of what each change to a payment changed, newest first: `changes` (`{ field: { from, to } }` — the changed fields only, each value shaped as the field: `splits` a list of `{ mode, amount }`, `paid_at` an instant, `contact_id` / `invoice_id` / `stock_purchase_id` / `medical_purchase_order_id` public ids, `payee_name` / `expense_category` / `reference` / `note` text, `attachment_keys` a list of keys — null where it was empty), `author_membership_id`, `created_at`. The payment's own `last_edit` is the newest of these. Another branch's payment without branch:read is a 404. Requires payment:read.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
          querystring: listPaymentEditsQueryDto,
        },
      },
      controller.edits,
    );
    zodApplication.post<PaymentParams>(
      '/payments/:payment_id/reverse',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Reverse a settled payment',
          description:
            "Undoes a payment on a closed day: `reason*` (1–280 — the reversal's note); optional `paid_at` (default now — the reversal's own day must be open, a 409 `day_closed`). Writes a `reversal` entry opposite to it, with its splits and links, and moves the invoice's paid amount and the pending credit's settled amount back. A payment whose day is still open is a 409 `day_open` (delete it instead); one with a live reversal, or a reversal, a 409 `already_reversed` — two reverses at once write one; once its reversal is deleted the payment may be reversed again (RC12). A medicine return's refund is reversed only with its return — a 409 `refund_of_return` (undo the return on the sale). A refund's package sessions it cancelled come back — a 409 `sessions_over_limit` when that would take the package past 999 (bug 145). An advance already used is a 409 `advance_used`; reversing a use of an advance gives the advance back (bug 151). A medical order due again takes its supplier's open credits at once (RC18). Money owed again to a deleted supplier or vendor brings them back — a 409 `record_restore_conflict` when another live one took the name. Answers with the reversal. Requires payment:delete.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
          body: ReversePaymentDto,
        },
      },
      controller.transition('reverse'),
    );
    zodApplication.post<PaymentParams>(
      '/payments/:payment_id/use-on-bill',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_CREATE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Use an advance on a bill',
          description:
            "Uses an advance — a receipt with no bill — on one of its contact's bills, in one request (RC11): `invoice_id*` (the bill) and `amount*` (more than 0). Writes a `give` pending credit from the advance (`source_payment_id`, reason \"Advance used on a bill\") and uses it on the bill at once — a receipt paid by `credit` on today at the bill's branch, naming the advance (`advance_payment_id`); no money moves, so the day's cash stays and the advance's own day, closed or not, never changes. At most what is left of the advance (`advance_left` — a 409 `more_than_left`, also when two uses of one advance meet: they run one after the other) and the bill's due (a 409 `more_than_due`). Not a live advance (a bill's or a credit's receipt, or one reversed) is a 409 `not_advance`; another contact's bill, or one gone, a 409 `other_contact`; nothing due, or a bill at a branch the caller cannot write in, a 409 `nothing_due`; today closed at that branch, a 409 `day_closed`. Deleting or reversing the receipt gives the advance back; restoring it, or deleting its reversal, takes it again (a 409 `more_than_left` when it was used elsewhere meanwhile). Another branch's advance without branch:read is a 404. Answers with the receipt. Requires payment:create.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
          body: UseAdvanceOnBillDto,
        },
      },
      controller.transition('use_on_bill'),
    );
    zodApplication.delete<PaymentParams>(
      '/payments/:payment_id',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_DELETE)],
        ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT,
        schema: {
          summary: 'Delete a payment',
          description:
            "Deletes a payment on an open day (a 409 `day_closed` — reverse a settled one; a 409 `already_reversed` while a live reversal undoes it; deleting a reversal puts the money back — a 409 `more_than_due` / `credit_closed` when it no longer fits, a 409 `record_restore_conflict` when the bill is gone or another contact's now), with why: `reason` (mistake, duplicate, not_needed, other) and a `note`, required for other. Its money comes off the invoice, the pending credit and the stock purchase (a 409 `more_than_paid` when a refund already took it); a refund's credit note goes with it — but a medicine return's refund, or the reversal of one, only with its return (a 409 `refund_of_return` — undo the return on the sale, RC9). A medical order due again takes its supplier's open credits at once (RC18). A refund's package sessions it cancelled come back — a 409 `sessions_over_limit` when that would take the package past 999; deleting a reversal of one takes them again — a 409 `sessions_in_use` when they were used meanwhile (bug 145). An advance already used is a 409 `advance_used`; deleting a use of an advance gives the advance back, and deleting the reversal of one takes it again — a 409 `more_than_left` when it was used elsewhere meanwhile (bug 151). Money owed again to a deleted supplier or vendor brings them back — a 409 `record_restore_conflict` when another live one took the name. Requires payment:delete.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
          querystring: recordDeleteQuerySchema,
        },
      },
      controller.remove,
    );
    zodApplication.post<PaymentParams>(
      '/payments/:payment_id/restore',
      {
        onRequest: [app.authenticate],
        preHandler: [requireOrganizationPermission(APP_PERMISSIONS.PAYMENT_DELETE)],
        config: { ...ORGANIZATION_SCOPED_AUTHED_RATE_LIMIT.config, idempotencyRequired: true },
        schema: {
          summary: 'Restore a payment',
          description:
            "Undoes a payment's delete on an open day (a 409 `day_closed`); its money goes back on the invoice and the pending credit (a 409 `more_than_due` / `credit_closed`), a refund's credit note with it; a medical order takes back its supplier's credits laid meanwhile first (RC18). A refund whose medicine return was undone, or a reversal of a live return's refund, is a 409 `refund_of_return`; a reversal of a payment reversed again since is a 409 `already_reversed`. A bill that is gone or another contact's now, or a reversal whose payment was deleted, or its amount or links changed, is a 409 `record_restore_conflict`; so is a reversal that leaves money owed to a deleted supplier or vendor whose name another live one took (else they come back). A refund whose package sessions were used meanwhile is a 409 `sessions_in_use`; a reversal of a refund gives its package sessions back — a 409 `sessions_over_limit` when that would take the package past 999 (bug 145). A use of an advance takes the advance again — a 409 `more_than_left` when it was used elsewhere meanwhile (bug 151). A live payment is a 409 `record_not_deleted`. Requires payment:delete.",
          tags: ['Payment'],
          params: paymentsIdParamsDto,
        },
      },
      controller.restore,
    );
  };
}
