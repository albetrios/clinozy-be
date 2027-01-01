import { z } from 'zod';
import { listSearchSortSchema, searchTermSchema } from '@/shared/utils/http/list-query.util.js';
import { listLimitQuerySchema } from '@/shared/utils/http/pagination.util.js';
import { trimmedStringMinMax } from '@/shared/utils/validation/validation.util.js';
import {
  instantSchema,
  moneySchema,
  percentSchema,
  recordDeleteQuerySchemaOf,
  recordIdListSchema,
  recordIdSchema,
  valueListSchema,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  finalAmountOrPercent,
  invoicePaidNowDto,
} from '@/domains/app/sub-domains/billing/invoices/invoices.dto.js';
import {
  INVOICE_ITEM_DESCRIPTION_MAX,
  INVOICE_REMARK_MAX,
} from '@/domains/app/sub-domains/billing/invoices/invoices.constants.js';
import { MEDICINE_QUANTITY_MAX } from '@/domains/app/sub-domains/medical/medicines/medicines.constants.js';
import {
  MEDICAL_SALE_ITEMS_MAX,
  MEDICAL_SALE_MEMBERS_MAX,
  MEDICAL_SALE_REFUND_MODE_VALUES,
  MEDICAL_SALE_RETURN_REASON_VALUES,
  MEDICAL_SALE_RETURN_UNDO_REASON_VALUES,
  MEDICAL_SALE_STATUS_VALUES,
  MEDICAL_SALE_VOID_REASON_VALUES,
} from './medical-sales.constants.js';

/** True when every entry of a list is different. */
const distinct = (values: readonly unknown[]) => new Set(values).size === values.length;

/** A pack count, 1–9999. */
const packsSchema = z.number().int().min(1).max(MEDICINE_QUANTITY_MAX);

/** Path params of the by-id sale routes. */
export const medicalSalesIdParamsDto = z
  .object({
    medical_sale_id: recordIdSchema,
  })
  .strict();

/**
 * Body of `POST /app/medical-sales` (11.H.8 #46, MD19): `branch_id*` (one of yours), `contact_id*`
 * (the buyer), `items*` (1–50: `medicine_id*` — each once — `quantity*`, `discount_percent` or the
 * agreed `final_amount` (bug 185, shared across the batches drawn), the medicine's near-expiry discount on near-expiry packs unless sent, `description` — printed under the line); optional `overall_discount`, `member_ids`
 * ("Prescribed by", up to 10), `patient_prescription_id`, `remark`, `payment` ("Paid now" —
 * needs payment:create).
 */
export const CreateMedicalSaleDto = z
  .object({
    branch_id: recordIdSchema,
    contact_id: recordIdSchema,
    items: z
      .array(
        z
          .object({
            medicine_id: recordIdSchema,
            quantity: packsSchema,
            discount_percent: percentSchema.optional(),
            // Bug 185 (RC15): the amount agreed for the medicine, GST included — not with a percent
            final_amount: moneySchema.optional(),
            // Printed under the line's name — on every line its batches draw (a sale's bill is locked)
            description: trimmedStringMinMax({ min: 1, max: INVOICE_ITEM_DESCRIPTION_MAX })
              .nullable()
              .optional(),
          })
          .strict()
          .superRefine((item, context) => finalAmountOrPercent({ item, context })),
      )
      .min(1)
      .max(MEDICAL_SALE_ITEMS_MAX)
      .refine((items) => distinct(items.map((item) => item.medicine_id)), {
        message: 'errors:validation.eachMedicineOnce',
      }),
    overall_discount: moneySchema.optional(),
    member_ids: z
      .array(recordIdSchema)
      .max(MEDICAL_SALE_MEMBERS_MAX)
      .refine(distinct, { message: 'errors:validation.eachMemberOnce' })
      .optional(),
    patient_prescription_id: recordIdSchema.optional(),
    remark: trimmedStringMinMax({ min: 1, max: INVOICE_REMARK_MAX }).optional(),
    payment: invoicePaidNowDto.optional(),
  })
  .strict();

/**
 * Body of `POST /app/medical-sales/{medical_sale_id}/returns` (11.H.8 #50, MD21): `items*` (1–50:
 * `invoice_item_id*` — each once — `quantity*`), `reason*`, `refund_mode*`; optional `note`.
 */
export const ReturnMedicalSaleDto = z
  .object({
    items: z
      .array(
        z
          .object({
            invoice_item_id: recordIdSchema,
            quantity: packsSchema,
          })
          .strict(),
      )
      .min(1)
      .max(MEDICAL_SALE_ITEMS_MAX)
      .refine((items) => distinct(items.map((item) => item.invoice_item_id)), {
        message: 'errors:validation.eachLineOnce',
      }),
    reason: z.enum(MEDICAL_SALE_RETURN_REASON_VALUES),
    refund_mode: z.enum(MEDICAL_SALE_REFUND_MODE_VALUES),
    note: trimmedStringMinMax({ min: 1, max: 280 }).optional(),
  })
  .strict();

/** Path params of "Undo return" (RC9): the sale and one of its returns. */
export const medicalSaleReturnParamsDto = z
  .object({
    medical_sale_id: recordIdSchema,
    medical_sale_return_id: recordIdSchema,
  })
  .strict();

/**
 * Body of `POST /app/medical-sales/{medical_sale_id}/returns/{medical_sale_return_id}/undo` (RC9):
 * `reason*` (mistake, wrong_mode, wrong_items, other) and a `note`, required for other.
 */
export const UndoMedicalSaleReturnDto = recordDeleteQuerySchemaOf(
  MEDICAL_SALE_RETURN_UNDO_REASON_VALUES,
);

/** The void's query — why (MD20): billed_by_mistake, wrong_items, customer_changed_mind, other. */
export const voidMedicalSaleQueryDto = recordDeleteQuerySchemaOf(MEDICAL_SALE_VOID_REASON_VALUES);

/**
 * Query of the Sales tab and its CSV (11.H.8 #44, #45): `q` (`S-983`, the buyer's name or phone, a
 * medicine's name), `status` and `branch_id` (several), `contact_id`, `medicine_id`,
 * `patient_prescription_id`, the created range (MD30 (a)); sort `sold_at` (default, newest first) |
 * `sale_number` | `total` | `contact_name` (A–Z, MD27).
 */
export const listMedicalSalesQueryDto = listSearchSortSchema([
  'sold_at',
  'sale_number',
  'total',
  'contact_name',
] as const)
  .extend({
    status: valueListSchema(MEDICAL_SALE_STATUS_VALUES).optional(),
    contact_id: recordIdSchema.optional(),
    branch_id: recordIdListSchema.optional(),
    medicine_id: recordIdSchema.optional(),
    patient_prescription_id: recordIdSchema.optional(),
    created_from: instantSchema.optional(),
    created_to: instantSchema.optional(),
  })
  .strict();

/**
 * Query of "Send payment reminders" (11.H.8 #52, MD25): `q` (the buyer's name or phone, a sale
 * number), the sales' created range, `branch_id` (several) and `limit` (1–100, default 25) — the
 * largest dues first; one answer, no cursor (a collection read, as the appointments' day counts).
 */
export const medicalSaleDuesQueryDto = listLimitQuerySchema
  .extend({
    q: searchTermSchema.optional(),
    created_from: instantSchema.optional(),
    created_to: instantSchema.optional(),
    branch_id: recordIdListSchema.optional(),
  })
  .strict();

/** Parsed {@link medicalSaleDuesQueryDto}. */
export type MedicalSaleDuesQuery = z.infer<typeof medicalSaleDuesQueryDto>;
/** Parsed {@link CreateMedicalSaleDto}. */
export type CreateMedicalSaleInput = z.infer<typeof CreateMedicalSaleDto>;
/** Parsed {@link UndoMedicalSaleReturnDto}. */
export type UndoMedicalSaleReturnInput = z.infer<typeof UndoMedicalSaleReturnDto>;
/** Parsed {@link ReturnMedicalSaleDto}. */
export type ReturnMedicalSaleInput = z.infer<typeof ReturnMedicalSaleDto>;
