import {
  resolveRecordIds,
  resolveRecordPublicIds,
  type BaseRecordRow,
} from '@/domains/app/base-record.repository.js';
import type { BaseRecordWriteContext } from '@/domains/app/base-record.types.js';
import { APP_PERMISSIONS } from '@/domains/app/app.permissions.js';
import { medicines } from '@/domains/app/sub-domains/medical/medicines/medicines.schema.js';
import {
  type MedicineBatchRow,
  MedicinesRepository,
} from '@/domains/app/sub-domains/medical/medicines/medicines.repository.js';
import { unitSellingRate } from '@/domains/app/sub-domains/medical/medicines/medicines.stock.js';
import { offerings } from '@/domains/app/sub-domains/offerings/offerings.schema.js';
import { OfferingsRepository } from '@/domains/app/sub-domains/offerings/offerings.repository.js';
import {
  billedPriceOf,
  categorySellsSessions,
  offersRunningAt,
} from '@/domains/app/sub-domains/offerings/offers/offers.pricing.js';
import { OffersRepository } from '@/domains/app/sub-domains/offerings/offers/offers.repository.js';
import type {
  BilledPrice,
  OfferCandidate,
} from '@/domains/app/sub-domains/offerings/offers/offers.types.js';
import {
  type OfferingSaleRefusal,
  offeringSaleRefusal,
} from '@/domains/app/sub-domains/offerings/offerings.sale.js';
import { PATIENT_OFFERING_SUGGESTION_STATUS } from '@/domains/app/sub-domains/patients/patient-offering-suggestions/patient-offering-suggestions.constants.js';
import { patient_offering_suggestions } from '@/domains/app/sub-domains/patients/patient-offering-suggestions/patient-offering-suggestions.schema.js';
import { PatientOfferingSuggestionsRepository } from '@/domains/app/sub-domains/patients/patient-offering-suggestions/patient-offering-suggestions.repository.js';
import { PATIENT_OFFERING_SESSIONS_MAX } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.constants.js';
import { PatientOfferingsRepository } from '@/domains/app/sub-domains/patients/patient-offerings/patient-offerings.repository.js';
import { PATIENT_TREATMENT_STATUS } from '@/domains/app/sub-domains/patients/patient-treatments/patient-treatments.constants.js';
import { patient_treatments } from '@/domains/app/sub-domains/patients/patient-treatments/patient-treatments.schema.js';
import { PatientTreatmentsRepository } from '@/domains/app/sub-domains/patients/patient-treatments/patient-treatments.repository.js';
import { ConflictError, fieldValidationError } from '@/shared/errors/index.js';
import {
  addDaysToCalendarDate,
  paiseOf,
  rupees,
  toAmount,
} from '@/shared/utils/validation/record-fields.util.js';
import {
  computeInvoiceAmounts,
  fullLineAmountOf,
  type InvoiceLineAmounts,
  type InvoiceLinePricing,
} from './invoices.amounts.js';
import { INVOICE_TYPE } from './invoices.constants.js';
import type { InvoiceItemInput } from './invoices.dto.js';
import type { InvoiceItemWriteRow, InvoicesRepository } from './invoices.repository.js';

const medicinesRepository = new MedicinesRepository();
const offeringsRepository = new OfferingsRepository();
const offersRepository = new OffersRepository();
const patientOfferingsRepository = new PatientOfferingsRepository();
const suggestionsRepository = new PatientOfferingSuggestionsRepository();
const treatmentsRepository = new PatientTreatmentsRepository();

/** The offering category of a consultation invoice's lines (B8). */
const CONSULTATION_CATEGORY = 'consultation';

/**
 * One line as a save plans it — as sent, or as another write sends it: a medical sale names the
 * batch each line draws from (`medicine_batch_id`, MD19), which no API body carries.
 */
export type InvoiceLineInput = InvoiceItemInput & { medicine_batch_id?: number };

/** The header a plan reads: where, what kind, for whom, when, and its overall discount. */
export interface InvoiceLineHeader {
  type: string;
  branchId: number;
  /** The contact's patient file — a session line's patient offering is its (PK4). */
  patientId: number | null;
  invoiceDate: string;
  overallDiscount: number;
}

/** One line as the save writes it (B9, B12, B13, B28). */
export interface PlannedInvoiceLine {
  /** Its place in the save's `items` (0-based) — the line a refusal names (`items/2`). */
  index: number;
  existing: InvoiceItemWriteRow | undefined;
  /** Whether it is a kept line whose offering or medicine this save changes. */
  changesItem: boolean;
  offering: BaseRecordRow | null;
  /** The columns the line row is written with. */
  values: Record<string, unknown>;
  /** The sessions its patient offering holds, when it sells sessions (PK4); null otherwise. */
  sessionsTotal: number | null;
  /**
   * The patient offering's `valid_until` for a new one, or a line changed to another offering
   * (invoice date + validity days, or none).
   */
  validUntil: string | null;
  /** The days that end date counts from the bill's date; null without one. */
  validityDays: number | null;
  /** The treatments it now bills (B28). */
  treatmentIds: number[];
  /**
   * The live offers its rate and sessions apply (M26) — the price offer, then the extra-sessions
   * one; none on a kept line, which keeps its snapshot (B12).
   */
  offerIds: string[];
  amounts: InvoiceLineAmounts;
}

/** A save's lines, the left-out ones, and the invoice's totals (B9). */
export interface InvoiceLinePlan {
  lines: PlannedInvoiceLine[];
  removedIds: number[];
  /** The plan rows its lines leave when the invoice moves to another patient (LO7). */
  releasedSuggestionIds: number[];
  totals: Record<string, number>;
}

/** A 400 on `items` with its message. */
function itemsError({
  messageKey,
  messageParams,
}: {
  messageKey: string;
  messageParams?: Record<string, string | number> | undefined;
}) {
  return fieldValidationError({
    field: 'items',
    messageKey,
    ...(messageParams ? { messageParams } : {}),
  });
}

/** Whether an offering sells sessions — its line creates a patient offering (PK4). */
function sellsSessions(offering: BaseRecordRow | null): boolean {
  return offering !== null && categorySellsSessions(offering.category);
}

/** The ids of a list of public ids (live rows of the organization) — unknown ones absent. */
async function resolveAll({
  table,
  organizationId,
  publicIds,
}: {
  table: Parameters<typeof resolveRecordIds>[0]['table'];
  organizationId: number;
  publicIds: readonly (string | null | undefined)[];
}): Promise<Map<string, number>> {
  return resolveRecordIds({
    table,
    organizationId,
    publicIds: publicIds.filter((id): id is string => typeof id === 'string'),
  });
}

/** The message of a line whose offering cannot be sold here (O13, O5). */
const OFFERING_SALE_REFUSAL_KEYS: Readonly<Record<OfferingSaleRefusal, string>> = {
  not_active: 'errors:validation.invoiceOfferingNotActive',
  not_at_branch: 'errors:validation.invoiceOfferingNotAtBranch',
};

/** B8, O13, O5: a new or changed offering line fits the invoice — active, offered here, the type's kind. */
async function assertOfferingFits(options: {
  offering: BaseRecordRow;
  line: number;
  header: InvoiceLineHeader;
  offeredBranches: ReadonlyMap<number, number[]>;
}): Promise<void> {
  const { offering, header } = options;
  const refusal = offeringSaleRefusal({
    isActive: offering.is_active === true,
    offeredBranchIds: options.offeredBranches.get(offering.id) ?? [],
    branchId: header.branchId,
  });
  if (refusal !== null) {
    throw itemsError({
      messageKey: OFFERING_SALE_REFUSAL_KEYS[refusal],
      messageParams: { line: options.line },
    });
  }
  if (header.type === INVOICE_TYPE.CONSULTATION && offering.category !== CONSULTATION_CATEGORY) {
    throw itemsError({ messageKey: 'errors:validation.invoiceConsultationOnly' });
  }
}

/**
 * The plan row a line invoices (PK7): the one it names — the patient's, for the same offering —
 * or, when it names none, the patient's live planned or accepted row for that offering.
 */
async function resolveSuggestion(options: {
  item: InvoiceItemInput;
  existing: InvoiceItemWriteRow | undefined;
  offeringId: number | null;
  patientId: number | null;
  suggestionIds: ReadonlyMap<string, number>;
}): Promise<number | null> {
  const { item } = options;
  if (item.patient_offering_suggestion_id === null) return null;
  if (item.patient_offering_suggestion_id === undefined) {
    if (options.existing) return options.existing.patient_offering_suggestion_id;
    if (options.offeringId === null || options.patientId === null) return null;
    return suggestionsRepository.findOpenRow({
      patientId: options.patientId,
      offeringId: options.offeringId,
    });
  }
  const id = options.suggestionIds.get(item.patient_offering_suggestion_id);
  const row = id === undefined ? null : await suggestionsRepository.findById(id);
  if (!row || row.patient_id !== options.patientId || row.offering_id !== options.offeringId) {
    throw itemsError({
      messageKey: 'errors:validation.invoiceSuggestionNotThePatients',
      messageParams: {
        id: item.patient_offering_suggestion_id,
      },
    });
  }
  return row.id;
}

/**
 * B28: the treatments a line bills — the patient's, done, of the line's offering, not billed yet,
 * and no more than the sessions it has left; else a 400 on `patient_treatment_ids`.
 */
async function resolveTreatments(options: {
  item: InvoiceItemInput;
  patientId: number | null;
  offeringId: number | null;
  sessionsLeft: number;
  treatmentIds: ReadonlyMap<string, number>;
}): Promise<number[]> {
  const publicIds = options.item.patient_treatment_ids ?? [];
  if (publicIds.length === 0) return [];
  const refuse = () =>
    fieldValidationError({
      field: 'patient_treatment_ids',
      messageKey: 'errors:validation.invoiceTreatmentNotBillable',
    });
  if (publicIds.length > options.sessionsLeft) throw refuse();
  const ids: number[] = [];
  for (const publicId of publicIds) {
    const id = options.treatmentIds.get(publicId);
    const treatment = id === undefined ? null : await treatmentsRepository.findById(id);
    if (
      !treatment ||
      treatment.patient_id !== options.patientId ||
      treatment.offering_id !== options.offeringId ||
      treatment.status !== PATIENT_TREATMENT_STATUS.DONE ||
      treatment.patient_offering_id !== null
    ) {
      throw refuse();
    }
    ids.push(treatment.id);
  }
  return ids;
}

/**
 * What an offering bills on the invoice's day at its branch (M26, routes-final §3.10) — the best
 * live offer on its base price, never below its lowest price ({@link billedPriceOf}).
 */
function billedPriceOfOffering(options: {
  offering: BaseRecordRow;
  header: InvoiceLineHeader;
  offers: ReadonlyMap<number, OfferCandidate[]>;
}): BilledPrice {
  const { offering } = options;
  return billedPriceOf({
    price: toAmount(offering.price) ?? 0,
    offerPrice: toAmount(offering.offer_price),
    minPrice: toAmount(offering.min_price) ?? 0,
    offers: offersRunningAt({
      offers: options.offers.get(offering.id) ?? [],
      branchIds: [options.header.branchId],
    }),
    day: options.header.invoiceDate,
    sellsSessions: sellsSessions(offering),
  });
}

/**
 * The snapshot of a line's item (B9): its name, rate, GST — the offering's billed price (M26), or
 * a medicine's unit price: the MRP printed on the batch it draws from, else the medicine's, over
 * its units per pack, rounded down (change-pharmacy-record-fields D2, D6) — with the medicine's
 * pack label and HSN code (D3).
 */
function snapshotOf(options: {
  offering: BaseRecordRow | null;
  medicine: BaseRecordRow | null;
  batch: MedicineBatchRow | null;
  billed: BilledPrice | null;
}): Record<string, unknown> {
  const { offering, medicine } = options;
  if (offering) {
    return {
      offering_id: offering.id,
      medicine_id: null,
      name: offering.name,
      pack_size: null,
      hsn_code: null,
      rate: options.billed?.rate ?? toAmount(offering.price) ?? 0,
      gst_percent: offering.gst_percent,
      is_gst_inclusive: offering.is_gst_inclusive,
    };
  }
  return {
    offering_id: null,
    medicine_id: medicine?.id,
    name: medicine?.name,
    pack_size: medicine?.pack_label ?? null,
    hsn_code: medicine?.hsn_code ?? null,
    rate: unitSellingRate({
      packMrp: toAmount(options.batch?.mrp) ?? toAmount(medicine?.mrp) ?? 0,
      unitsPerPack: Number(medicine?.units_per_pack ?? 1),
    }),
    gst_percent: medicine?.gst_percent,
    is_gst_inclusive: true,
  };
}

/** The internal ids of what a save's lines name — one read per kind of id. */
interface InvoiceLineIds {
  offerings: Map<string, number>;
  /** The public id of each offering the stored lines sell — deleted ones too (O13). */
  keptOfferings: Map<number, string>;
  medicines: Map<string, number>;
  suggestions: Map<string, number>;
  treatments: Map<string, number>;
}

/** Resolves the offerings, medicines, plan rows and treatments a save's lines name. */
async function resolveLineIds({
  organizationId,
  items,
  existing,
}: {
  organizationId: number;
  items: readonly InvoiceItemInput[];
  existing: readonly InvoiceItemWriteRow[];
}): Promise<InvoiceLineIds> {
  return {
    keptOfferings: await resolveRecordPublicIds({
      table: offerings,
      ids: existing.flatMap((row) => (row.offering_id === null ? [] : [row.offering_id])),
    }),
    offerings: await resolveAll({
      table: offerings,
      organizationId,
      publicIds: items.map((item) => item.offering_id),
    }),
    medicines: await resolveAll({
      table: medicines,
      organizationId,
      publicIds: items.map((item) => item.medicine_id),
    }),
    suggestions: await resolveAll({
      table: patient_offering_suggestions,
      organizationId,
      publicIds: items.map((item) => item.patient_offering_suggestion_id),
    }),
    treatments: await resolveAll({
      table: patient_treatments,
      organizationId,
      publicIds: items.flatMap((item) => item.patient_treatment_ids ?? []),
    }),
  };
}

/** What a line's item is after the save — sent, else kept — and whether the save changes it. */
interface LineItem {
  offeringId: number | null;
  medicineId: number | null;
  changesItem: boolean;
}

/**
 * B8: a line's item — the offering or medicine it sends (live here, or the one the kept line
 * already sells, deleted since or not — O13; a 400 otherwise), else the kept line's — of the kind
 * the invoice's type takes.
 */
function resolveLineItem(options: {
  item: InvoiceItemInput;
  /** Its place on the bill (1-based), for a refusal. */
  line: number;
  kept: InvoiceItemWriteRow | undefined;
  ids: InvoiceLineIds;
  type: string;
}): LineItem {
  const { item, kept, ids } = options;
  const keptOfferingId = kept?.offering_id ?? null;
  const sendsKeptOffering =
    item.offering_id !== undefined &&
    keptOfferingId !== null &&
    ids.keptOfferings.get(keptOfferingId) === item.offering_id;
  const liveOfferingId =
    item.offering_id === undefined ? undefined : ids.offerings.get(item.offering_id);
  const sentOfferingId = sendsKeptOffering ? keptOfferingId : liveOfferingId;
  const sentMedicineId =
    item.medicine_id === undefined ? undefined : ids.medicines.get(item.medicine_id);
  if (item.offering_id !== undefined && sentOfferingId === undefined) {
    throw itemsError({
      messageKey: 'errors:validation.invoiceOfferingNotActive',
      messageParams: { line: options.line },
    });
  }
  if (item.medicine_id !== undefined && sentMedicineId === undefined) {
    throw itemsError({
      messageKey: 'errors:validation.invoiceMedicineNotLive',
      messageParams: { line: options.line },
    });
  }
  const itemSent = sentOfferingId !== undefined || sentMedicineId !== undefined;
  const offeringId =
    sentOfferingId ?? (sentMedicineId === undefined ? (kept?.offering_id ?? null) : null);
  const medicineId =
    sentMedicineId ?? (sentOfferingId === undefined ? (kept?.medicine_id ?? null) : null);
  const isMedical = options.type === INVOICE_TYPE.MEDICAL;
  if ((offeringId !== null) === isMedical) {
    throw itemsError({
      messageKey: isMedical
        ? 'errors:validation.invoiceMedicalLinesOnly'
        : 'errors:validation.invoiceOfferingLinesOnly',
    });
  }
  return {
    offeringId,
    medicineId,
    changesItem: itemSent && (offeringId !== kept?.offering_id || medicineId !== kept?.medicine_id),
  };
}

/** A kept line's snapshot, unchanged (B12). */
function keptSnapshot(kept: InvoiceItemWriteRow): Record<string, unknown> {
  return {
    offering_id: kept.offering_id,
    medicine_id: kept.medicine_id,
    name: kept.name,
    pack_size: kept.pack_size,
    hsn_code: kept.hsn_code,
    rate: toAmount(kept.rate) ?? 0,
    gst_percent: kept.gst_percent,
    is_gst_inclusive: kept.is_gst_inclusive,
  };
}

/** What one line's plan needs beyond the line itself. */
interface LinePlanContext {
  header: InvoiceLineHeader;
  ids: InvoiceLineIds;
  offeredBranches: Map<number, number[]>;
  /** The offers that name each offering, at every branch — {@link offersRunningAt} picks (M26). */
  offers: Map<number, OfferCandidate[]>;
  /** The invoice moves to another patient: its lines leave the old one's plan rows (LO7). */
  movesPatient: boolean;
  readOffering: (id: number) => Promise<BaseRecordRow | null>;
}

/**
 * PK4: the sessions a line sells. A kept line keeps its own whatever its offering is today (what it
 * was sold with, free sessions included, B12, less what staff took off, PK6) — another quantity adds
 * or takes what the changed units were sold with, below 1 when staff took too many off since (the
 * plan refuses that) — and one that sold none sells
 * none. A new or changed line sells the offering's sessions plus the best live extra-sessions offer's
 * (M26), per unit; null for an offering that sells no sessions.
 *
 * @remarks
 * - **Algorithm:** the stored sessions of a kept line are its patient offering's, null without one,
 *   and so are the sessions one unit was sold with (`sessions_per_unit`) — what staff took off says
 *   nothing about the units added or taken (fix-bill-save-and-contact-form BF17). Not known (an old
 *   sale, BF19): the stored sessions over the quantity, rounded, and at least one session left.
 * - **Failure modes:** none.
 */
export function sessionsOf(options: {
  offering: BaseRecordRow | null;
  kept: Pick<InvoiceItemWriteRow, 'quantity' | 'sessions_total' | 'sessions_per_unit'> | undefined;
  keepsItem: boolean;
  quantity: number;
  extraSessions: number;
}): number | null {
  const { offering, kept } = options;
  if (options.keepsItem && kept) {
    const stored = kept.sessions_total;
    if (stored === null) return null;
    const units = options.quantity - kept.quantity;
    if (kept.sessions_per_unit !== null) return stored + units * kept.sessions_per_unit;
    return Math.max(1, stored + units * Math.max(1, Math.round(stored / kept.quantity)));
  }
  if (!sellsSessions(offering)) return null;
  return (Number(offering?.sessions ?? 1) + options.extraSessions) * options.quantity;
}

/**
 * Refuses a line change the invoice cannot take: a new or changed offering that does not fit the
 * invoice (its branch, its patient file), and a line whose sessions were spent being changed (B13).
 */
async function assertLineChangeAllowed(options: {
  item: InvoiceLineInput;
  line: number;
  kept: InvoiceItemWriteRow | undefined;
  offering: Awaited<ReturnType<LinePlanContext['readOffering']>>;
  changesItem: boolean;
  plan: LinePlanContext;
}): Promise<void> {
  const { item, kept, offering, changesItem, plan } = options;
  if (offering && (!kept || changesItem)) {
    await assertOfferingFits({
      offering,
      line: options.line,
      header: plan.header,
      offeredBranches: plan.offeredBranches,
    });
  }
  const spent = kept?.sessions_used ?? 0;
  if (spent > 0 && (changesItem || item.quantity !== kept?.quantity)) {
    throw new ConflictError('errors:invoiceOfferingInUse').withReason('offering_in_use');
  }
  if (changesItem) await assertNoCancelledSessions(kept?.patient_offering_id ?? null);
}

/**
 * Bug 145 follow-up (B5b): a package a refund cancelled sessions of keeps its item and its line — a
 * changed item would size it from the new offering and revive what was given back, and a removed
 * line would take the package (and the credit note's record of it) away. A 409
 * `package_sessions_cancelled`: undo the refund first, then change the bill — or sell the right
 * offering as a new line.
 *
 * @remarks
 * - **Algorithm:** one read of the package; the caller holds the bill's lock, which every refund
 *   of it takes too, so no refund slips in between.
 * - **Failure modes:** `ConflictError` `package_sessions_cancelled`.
 */
async function assertNoCancelledSessions(patientOfferingId: number | null): Promise<void> {
  if (patientOfferingId === null) return;
  const held = await patientOfferingsRepository.findById(patientOfferingId);
  if (Number(held?.sessions_cancelled ?? 0) === 0) return;
  throw new ConflictError('errors:invoicePackageSessionsCancelled', {
    count: Number(held?.sessions_cancelled),
  }).withReason('package_sessions_cancelled');
}

/**
 * BF21: a unit is not taken off a line when fewer sessions are left than it was sold with — staff took
 * them off before, and leaving one would give the rest away once the unit comes back. A 400
 * `sessions_already_taken_off` on the line.
 */
function assertSessionsLeft({
  sessionsTotal,
  index,
  name,
}: {
  sessionsTotal: number | null;
  index: number;
  name: unknown;
}): void {
  if (sessionsTotal === null || sessionsTotal >= 1) return;
  throw fieldValidationError({
    field: `items/${index}`,
    messageKey: 'errors:validation.invoiceSessionsAlreadyTakenOff',
    messageParams: { name: String(name) },
  }).withReason('sessions_already_taken_off');
}

/** PK4: how long what a line sells lasts — its offering's days, counted from the bill's date. */
function validityOf({
  offering,
  invoiceDate,
}: {
  offering: Awaited<ReturnType<LinePlanContext['readOffering']>>;
  invoiceDate: string;
}): Pick<PlannedInvoiceLine, 'validUntil' | 'validityDays'> {
  const days = Number(offering?.validity_days ?? 0);
  if (days <= 0) return { validUntil: null, validityDays: null };
  return { validUntil: addDaysToCalendarDate({ date: invoiceDate, days }), validityDays: days };
}

/**
 * Bug 185 (RC14): the agreed final amount a line is saved with — the one sent (`null` clears it);
 * none once another percent is sent; else a kept line keeps its own while its item and quantity
 * stay (its rate is its snapshot then), and drops to the percent it came to otherwise. A kept line
 * sent with the very percent it stores — the derived one an older tab or the previous release sends
 * back for every line — keeps its final: only a different percent clears it.
 */
function finalAmountOf({
  item,
  kept,
  keepsItem,
}: {
  item: InvoiceLineInput;
  kept: InvoiceItemWriteRow | undefined;
  keepsItem: boolean;
}): number | null {
  if (item.final_amount !== undefined) return item.final_amount;
  if (!(keepsItem && kept) || item.quantity !== kept.quantity) return null;
  const sendsOtherPercent =
    item.discount_percent !== undefined &&
    paiseOf(item.discount_percent) !== paiseOf(toAmount(kept.discount_percent) ?? 0);
  return sendsOtherPercent ? null : (toAmount(kept.final_amount) ?? null);
}

/**
 * Plans one line (B8–B13, B28): its item, the fit, the spent-session guard, the snapshot (a new or
 * changed offering line at its billed price — the best live offer, M26), the sessions and validity
 * it sells, the treatments it bills and the plan row it invoices.
 */
async function planLine(options: {
  item: InvoiceLineInput;
  index: number;
  kept: InvoiceItemWriteRow | undefined;
  plan: LinePlanContext;
}): Promise<Omit<PlannedInvoiceLine, 'amounts'>> {
  const { item, kept, plan } = options;
  const { header } = plan;
  const line = options.index + 1;
  const { offeringId, medicineId, changesItem } = resolveLineItem({
    item,
    line,
    kept,
    ids: plan.ids,
    type: header.type,
  });
  const offering = offeringId === null ? null : await plan.readOffering(offeringId);
  await assertLineChangeAllowed({ item, line, kept, offering, changesItem, plan });
  const spent = kept?.sessions_used ?? 0;
  const keepsItem = kept !== undefined && !changesItem;
  const medicine =
    medicineId === null || keepsItem ? null : await medicinesRepository.findById(medicineId);
  const billed =
    offering && !keepsItem
      ? billedPriceOfOffering({ offering, header, offers: plan.offers })
      : null;
  const batch =
    medicine === null || item.medicine_batch_id === undefined
      ? null
      : await medicinesRepository.findBatch(item.medicine_batch_id);
  const snapshot = keepsItem
    ? keptSnapshot(kept)
    : snapshotOf({ offering, medicine, batch, billed });
  const sessionsTotal = sessionsOf({
    offering,
    kept,
    keepsItem,
    quantity: item.quantity,
    extraSessions: billed?.extraSessions ?? 0,
  });
  assertSessionsLeft({ sessionsTotal, index: options.index, name: snapshot.name });
  await assertRoomForCancelled({
    kept,
    sessionsTotal,
    patientId: header.patientId,
    index: options.index,
    name: snapshot.name,
  });
  return {
    index: options.index,
    existing: kept,
    changesItem: kept !== undefined && changesItem,
    offering,
    sessionsTotal,
    ...validityOf({ offering, invoiceDate: header.invoiceDate }),
    treatmentIds: await resolveTreatments({
      item,
      patientId: header.patientId,
      offeringId,
      sessionsLeft: sessionsTotal === null ? 0 : sessionsTotal - spent,
      treatmentIds: plan.ids.treatments,
    }),
    offerIds: billed
      ? [billed.priceOfferId, billed.extraOfferId].filter((id): id is string => id !== null)
      : [],
    values: {
      ...snapshot,
      line_number: line,
      quantity: item.quantity,
      // With a final the percent is the one it comes to, set with the amounts (bug 185)
      discount_percent: item.discount_percent ?? toAmount(kept?.discount_percent) ?? 0,
      final_amount: finalAmountOf({ item, kept, keepsItem }),
      description: item.description === undefined ? (kept?.description ?? null) : item.description,
      batch_number:
        item.batch_number === undefined ? (kept?.batch_number ?? null) : item.batch_number,
      ...(item.medicine_batch_id === undefined
        ? {}
        : { medicine_batch_id: item.medicine_batch_id }),
      patient_offering_suggestion_id: await resolveSuggestion({
        item,
        existing: changesItem || plan.movesPatient ? undefined : kept,
        offeringId,
        patientId: header.patientId,
        suggestionIds: plan.ids.suggestions,
      }),
    },
  };
}

/**
 * Bug 185: an agreed final amount is at most what the line comes to with no discount — a 400 on
 * the line (`items/<n>`) naming that full price.
 */
function assertFinalWithinFullPrice({
  line,
  index,
  name,
}: {
  line: InvoiceLinePricing;
  index: number;
  name: unknown;
}): void {
  if (line.finalAmount === null || line.finalAmount === undefined) return;
  const full = fullLineAmountOf(line);
  if (paiseOf(line.finalAmount) <= paiseOf(full)) return;
  throw fieldValidationError({
    field: `items/${index}`,
    messageKey: 'errors:validation.invoiceFinalAboveFullPrice',
    messageParams: { name: String(name), full: rupees(full) },
  }).withReason('final_above_full_price');
}

/** B9: the planned lines with their amounts, and the invoice's totals — the overall discount at most what the lines come to. */
function withAmounts({
  pending,
  overallDiscount,
}: {
  pending: readonly Omit<PlannedInvoiceLine, 'amounts'>[];
  overallDiscount: number;
}): { lines: PlannedInvoiceLine[]; totals: InvoiceLinePlan['totals'] } {
  const pricing = pending.map(
    (line): InvoiceLinePricing => ({
      quantity: Number(line.values.quantity),
      rate: Number(line.values.rate),
      discountPercent: Number(line.values.discount_percent),
      gstPercent: Number(line.values.gst_percent),
      isGstInclusive: line.values.is_gst_inclusive === true,
      finalAmount: (line.values.final_amount as number | null | undefined) ?? null,
    }),
  );
  for (const [index, line] of pricing.entries()) {
    assertFinalWithinFullPrice({
      line,
      index: pending[index]!.index,
      name: pending[index]!.values.name,
    });
  }
  const computed = computeInvoiceAmounts({ lines: pricing, overallDiscount });
  if (overallDiscount > computed.afterLineDiscounts) {
    throw fieldValidationError({
      field: 'overall_discount',
      messageKey: 'errors:validation.invoiceOverallDiscountTooHigh',
    });
  }
  return {
    lines: pending.map((line, index) => {
      const amounts = computed.lines[index]!;
      return {
        ...line,
        values: { ...line.values, discount_percent: amounts.discountPercent },
        amounts,
      };
    }),
    totals: {
      subtotal: computed.subtotal,
      discount_total: computed.discountTotal,
      taxable_total: computed.taxableTotal,
      gst_total: computed.gstTotal,
      total: computed.total,
    },
  };
}

/**
 * Plans an invoice's lines for a save (routes-final 8.A, B8–B13, B28): resolves each line's item,
 * checks it fits the invoice, keeps or takes its snapshot, links its plan row and the treatments
 * it bills, computes every amount, and refuses what the save may not do.
 *
 * @remarks
 * - **Algorithm:** a line sent with an `id` is a kept line (its snapshot stays unless its item
 *   changes), without one a new line; a stored line left out is removed. A new or changed
 *   offering line bills the best live offer on the invoice's day at its branch, never below the
 *   lowest price, and a session line adds the best extra-sessions offer's free sessions (M26,
 *   routes-final §3.10). A kept line keeps an offering deleted since (O13); on an invoice moving
 *   to another patient (`movesPatient`) it links that patient's plan row, as a new line does. One
 *   read per kind of id; the amounts from {@link computeInvoiceAmounts}.
 * - **Failure modes:** `ValidationError` on `items` (a line of another invoice, the wrong kind for
 *   the type, an inactive offering or one not offered here, another patient's plan row),
 *   `patient_treatment_ids`, `overall_discount` (more than the lines come to), and
 *   `below_lowest_price` (B10), `sessions_already_taken_off` (BF21) and a kept package line past 999
 *   with what refunds cancelled (B5b), all on `items/<n>` — the line; `ConflictError` `offering_in_use` (a
 *   line whose patient offering has a spent session removed, or its offering or quantity changed).
 */
export async function planInvoiceLines(options: {
  context: BaseRecordWriteContext;
  header: InvoiceLineHeader;
  items: readonly InvoiceLineInput[];
  existing: readonly InvoiceItemWriteRow[];
  movesPatient?: boolean;
}): Promise<InvoiceLinePlan> {
  const { context, header, items, existing } = options;
  const ids = await resolveLineIds({
    organizationId: context.organizationId,
    items,
    existing,
  });
  const existingByPublicId = new Map(existing.map((row) => [row.public_id, row]));
  const offeringRows = new Map<number, BaseRecordRow>();
  const plan: LinePlanContext = {
    header,
    ids,
    offeredBranches: await offeringsRepository.findOfferedBranches([...ids.offerings.values()]),
    // Only a sent offering takes a new snapshot — a kept line keeps its rate (B12)
    offers: await offersRepository.findOfferCandidates([...ids.offerings.values()]),
    movesPatient: options.movesPatient === true,
    readOffering: async (id) => {
      if (!offeringRows.has(id)) {
        // A kept line's offering may be deleted since — it still sells what it sold (O13)
        const row = await offeringsRepository.findById(id, { includeDeleted: true });
        if (row) offeringRows.set(id, row);
      }
      return offeringRows.get(id) ?? null;
    },
  };
  const keptIds = new Set<number>();
  const pending: Omit<PlannedInvoiceLine, 'amounts'>[] = [];
  for (const [index, item] of items.entries()) {
    const kept = item.id === undefined ? undefined : existingByPublicId.get(item.id);
    if (item.id !== undefined && !kept) {
      throw itemsError({
        messageKey: 'errors:validation.invoiceItemNotOnInvoice',
        messageParams: { id: item.id },
      });
    }
    if (kept) keptIds.add(kept.id);
    pending.push(await planLine({ item, index, kept, plan }));
  }
  const removed = existing.filter((row) => !keptIds.has(row.id));
  if (removed.some((row) => (row.sessions_used ?? 0) > 0)) {
    throw new ConflictError('errors:invoiceOfferingInUse').withReason('offering_in_use');
  }
  for (const row of removed) await assertNoCancelledSessions(row.patient_offering_id);
  const { lines, totals } = withAmounts({ pending, overallDiscount: header.overallDiscount });
  await assertNotBelowLowestPrice({ lines, context });
  return {
    lines,
    removedIds: removed.map((row) => row.id),
    releasedSuggestionIds: plan.movesPatient
      ? existing.flatMap((row) => row.patient_offering_suggestion_id ?? [])
      : [],
    totals,
  };
}

/**
 * B10: no offering line's net per unit — after its discounts, before GST is added — below the
 * offering's lowest price; the 400 names the line (`items/<n>`, its place in the save's `items` —
 * D81, PAY-M1), and the floor only to holders of `offering:lower_price:read`.
 */
async function assertNotBelowLowestPrice({
  lines,
  context,
}: {
  lines: readonly PlannedInvoiceLine[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  for (const line of lines) {
    const floor = toAmount(line.offering?.min_price) ?? 0;
    const quantity = Number(line.values.quantity);
    if (line.offering && paiseOf(line.amounts.net) < paiseOf(floor) * quantity) {
      const showsFloor = await context.can(APP_PERMISSIONS.OFFERING_LOWER_PRICE_READ);
      throw fieldValidationError({
        field: `items/${line.index}`,
        messageKey: showsFloor
          ? 'errors:validation.invoiceBelowLowestPriceFloor'
          : 'errors:validation.invoiceBelowLowestPrice',
        messageParams: { name: String(line.values.name), ...(showsFloor ? { floor } : {}) },
      }).withReason('below_lowest_price');
    }
  }
}

/** A line's amounts as its row's columns. */
function amountColumns(amounts: InvoiceLineAmounts): Record<string, number> {
  return {
    discount_amount: amounts.discountAmount,
    taxable_amount: amounts.taxableAmount,
    gst_amount: amounts.gstAmount,
    amount: amounts.amount,
  };
}

/**
 * B28, TR13: links each treatment a line bills to its patient offering and spends a session for
 * it — the session takes a free number of the offering's; one billed meanwhile is a 409
 * `treatment_billed`.
 */
async function billTreatments(options: {
  patientOfferingId: number;
  treatmentIds: readonly number[];
  context: BaseRecordWriteContext;
}): Promise<void> {
  for (const treatmentId of options.treatmentIds) {
    const spent = await patientOfferingsRepository.adjust({
      id: options.patientOfferingId,
      column: 'sessions_used',
      delta: 1,
      ceilingColumn: 'sessions_total',
      userId: options.context.userId,
    });
    const linked =
      spent &&
      (await treatmentsRepository.linkToPatientOffering({
        treatmentId,
        patientOfferingId: options.patientOfferingId,
        sessionNumber: await treatmentsRepository.freeSessionNumber({
          patientOfferingId: options.patientOfferingId,
          count: Number(spent.sessions_used),
        }),
        userId: options.context.userId,
      }));
    if (!linked)
      throw new ConflictError('errors:invoiceTreatmentBilled').withReason('treatment_billed');
  }
}

/**
 * Writes a planned save's lines (B12, B13, PK4, PK7, B28): removes the left-out lines (their
 * unspent patient offerings with them), changes the kept ones and adds the new ones; keeps each
 * session line's patient offering in step; marks the plan rows it invoices accepted — and, when the
 * invoice moved to another patient, the old one's planned again; bills the treatments named.
 */
export async function writeInvoiceLines(options: {
  repository: InvoicesRepository;
  invoice: BaseRecordRow;
  plan: InvoiceLinePlan;
  patientId: number | null;
  context: BaseRecordWriteContext;
}): Promise<void> {
  const { repository, invoice, plan, context } = options;
  await repository.deleteItems(plan.removedIds);
  for (const line of plan.lines) {
    const values = { ...line.values, ...amountColumns(line.amounts) };
    let itemId: number;
    if (line.existing) {
      itemId = line.existing.id;
      await repository.updateItem({ id: itemId, values, userId: context.userId });
    } else {
      itemId = await repository.insertItem({
        ...values,
        invoice_id: invoice.id,
        organization_id: context.organizationId,
        created_by_user_id: context.userId,
        updated_by_user_id: context.userId,
      });
    }
    const patientOfferingId = await syncPatientOffering({
      line,
      itemId,
      patientId: options.patientId,
      context,
    });
    if (patientOfferingId !== null) {
      await billTreatments({ patientOfferingId, treatmentIds: line.treatmentIds, context });
    }
    if (typeof line.values.patient_offering_suggestion_id === 'number') {
      await suggestionsRepository.update(
        line.values.patient_offering_suggestion_id,
        { status: PATIENT_OFFERING_SUGGESTION_STATUS.ACCEPTED },
        context.userId,
      );
    }
  }
  await suggestionsRepository.release({
    ids: plan.releasedSuggestionIds,
    userId: context.userId,
  });
}

/**
 * B5b (bug 145): a kept package line's new session count leaves room for what refunds cancelled of
 * its package (`sessions_total + sessions_cancelled` within 999), so those refunds can always be
 * undone — a 400 on `items/<n>` naming the most. Planned for a save and a change preview alike
 * (B5c), so the preview refuses what the save would; a save holds the bill's lock, which every
 * refund of it takes too.
 */
async function assertRoomForCancelled(options: {
  kept: InvoiceItemWriteRow | undefined;
  sessionsTotal: number | null;
  patientId: number | null;
  index: number;
  name: unknown;
}): Promise<void> {
  const { kept, sessionsTotal } = options;
  const id = kept?.patient_offering_id ?? null;
  if (id === null || sessionsTotal === null || options.patientId === null) return;
  if (sessionsTotal === kept?.sessions_total) return;
  const held = await patientOfferingsRepository.findById(id);
  const cancelled = Number(held?.sessions_cancelled ?? 0);
  if (sessionsTotal + cancelled <= PATIENT_OFFERING_SESSIONS_MAX) return;
  throw fieldValidationError({
    field: `items/${options.index}`,
    messageKey: 'errors:validation.invoiceSessionsOverCancelled',
    messageParams: {
      name: String(options.name),
      count: cancelled,
      most: PATIENT_OFFERING_SESSIONS_MAX - cancelled,
    },
  });
}

/**
 * PK4: a session line's patient offering — created for a new one, kept in step with a changed one
 * (its offering and sessions, while nothing is spent, and another offering's end date), removed when the line no longer sells
 * sessions; returns its id, or null.
 */
async function syncPatientOffering(options: {
  line: PlannedInvoiceLine;
  itemId: number;
  patientId: number | null;
  context: BaseRecordWriteContext;
}): Promise<number | null> {
  const { line, context } = options;
  const current = line.existing?.patient_offering_id ?? null;
  if (line.sessionsTotal === null || options.patientId === null) {
    await assertNoCancelledSessions(current);
    if (current !== null) await patientOfferingsRepository.deleteById(current);
    return null;
  }
  if (current !== null) {
    await patientOfferingsRepository.update(
      current,
      {
        offering_id: line.offering?.id,
        // An unchanged count is not written: staff may lower it at this moment (PK6)
        ...(line.sessionsTotal === line.existing?.sessions_total
          ? {}
          : { sessions_total: line.sessionsTotal }),
        ...(line.changesItem
          ? { valid_until: line.validUntil, validity_days: line.validityDays }
          : {}),
      },
      context.userId,
    );
    return current;
  }
  const created = await patientOfferingsRepository.insert({
    organization_id: context.organizationId,
    patient_id: options.patientId,
    offering_id: line.offering?.id,
    invoice_item_id: options.itemId,
    sessions_total: line.sessionsTotal,
    valid_until: line.validUntil,
    validity_days: line.validityDays,
    created_by_user_id: context.userId,
    updated_by_user_id: context.userId,
  });
  return created.id;
}
