import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { CreateAppointmentDto } from '@/domains/app/sub-domains/appointments/appointments.dto.js';
import { CreateInvoiceDto } from '@/domains/app/sub-domains/billing/invoices/invoices.dto.js';
import { CreateBranchDto } from '@/domains/app/sub-domains/branches/branches.dto.js';
import {
  CreateContactDto,
  listContactsQueryDto,
} from '@/domains/app/sub-domains/contacts/contacts.dto.js';
import { CreateLeadDto } from '@/domains/app/sub-domains/leads/leads.dto.js';
import { updateMembershipPreferencesDto } from '@/domains/app/sub-domains/memberships/membership-preferences/membership-preferences.dto.js';
import { createMembershipSavedViewDto } from '@/domains/app/sub-domains/memberships/membership-saved-views/membership-saved-views.dto.js';
import { CreateOfferingDto } from '@/domains/app/sub-domains/offerings/offerings.dto.js';
import {
  listPatientsQueryDto,
  UpdatePatientDto,
} from '@/domains/app/sub-domains/patients/patients.dto.js';
import { CreatePatientTreatmentDto } from '@/domains/app/sub-domains/patients/patient-treatments/patient-treatments.dto.js';
import { CreateStockPurchaseDto } from '@/domains/app/sub-domains/stock/stock-purchases/stock-purchases.dto.js';
import { CreateTaskDto } from '@/domains/app/sub-domains/tasks/tasks.dto.js';
import { webauthnAuthenticateVerifyDto } from '@/domains/auth/sub-domains/auth-webauthn/webauthn.dto.js';
import { CreateWebhookDto } from '@/domains/notify/sub-domains/webhook/webhook.dto.js';
import {
  createOrganizationDto,
  updateOrganizationDto,
} from '@/domains/tenancy/sub-domains/organization/organization.dto.js';
import {
  createOrganizationApiKeyDto,
  updateOrganizationApiKeyDto,
} from '@/domains/tenancy/sub-domains/organization/organization-api-key/organization-api-key.dto.js';
import { updateOrganizationSettingsDto } from '@/domains/tenancy/sub-domains/organization/organization-settings/organization-settings.dto.js';
import { CreateUserBugReportDto } from '@/domains/user/sub-domains/user-bug-report/user-bug-report.dto.js';
import { dataExportIdParamDto } from '@/domains/user/sub-domains/user-data-export/user-data-export.dto.js';
import { UpdateMeDto } from '@/domains/user/user.dto.js';

const NUL = '\u0000';
const THREE_ZERO_WIDTH_SPACES = '\u200b\u200b\u200b';

/** One request text: the schema, a body carrying the bad text (other fields may be missing), its field. */
interface RequestTextCase {
  name: string;
  schema: z.ZodType;
  data: unknown;
  field: string;
}

/** A passkey sign-in body whose credential `id` is `id`. */
function passkeySignIn(id: string) {
  return {
    challenge_token: 'c'.repeat(64),
    response: {
      id,
      rawId: 'cmF3',
      response: { clientDataJSON: 'Y2xpZW50', authenticatorData: 'YXV0aA', signature: 'c2ln' },
      type: 'public-key',
    },
  };
}

/** Plain text fields: a NUL in one is `errors:validation.nulCharacter` on that field. */
const NUL_CASES: RequestTextCase[] = [
  {
    name: 'organization name',
    schema: createOrganizationDto,
    data: { name: `Acme${NUL}` },
    field: 'name',
  },
  {
    name: 'organization rename',
    schema: updateOrganizationDto,
    data: { name: `Acme${NUL}` },
    field: 'name',
  },
  {
    name: 'API key name',
    schema: createOrganizationApiKeyDto,
    data: { name: `Deploy${NUL}` },
    field: 'name',
  },
  {
    name: 'API key rename',
    schema: updateOrganizationApiKeyDto,
    data: { name: `Deploy${NUL}` },
    field: 'name',
  },
  {
    name: 'first name',
    schema: UpdateMeDto,
    data: { first_name: `Ana${NUL}` },
    field: 'first_name',
  },
  {
    name: 'bug report',
    schema: CreateUserBugReportDto,
    data: { description: `Broken${NUL}` },
    field: 'description',
  },
  {
    name: 'data export id',
    schema: dataExportIdParamDto,
    data: { data_export_id: `dex_${NUL}` },
    field: 'data_export_id',
  },
  {
    name: 'webhook URL',
    schema: CreateWebhookDto,
    data: { url: `https://hooks.example/${NUL}` },
    field: 'url',
  },
  {
    name: 'passkey sign-in credential id',
    schema: webauthnAuthenticateVerifyDto,
    data: passkeySignIn(`Y3JlZA${NUL}`),
    field: 'response',
  },
  {
    name: 'contact name',
    schema: CreateContactDto,
    data: { first_name: `Riya${NUL}` },
    field: 'first_name',
  },
  {
    name: 'contact search',
    schema: listContactsQueryDto,
    data: { q: `ri${NUL}ya` },
    field: 'q',
  },
  {
    name: 'patient search',
    schema: listPatientsQueryDto,
    data: { q: `PT-${NUL}` },
    field: 'q',
  },
  {
    name: 'patient notes',
    schema: UpdatePatientDto,
    data: { notes: `Dry skin${NUL}` },
    field: 'notes',
  },
  { name: 'lead notes', schema: CreateLeadDto, data: { notes: `Call${NUL}` }, field: 'notes' },
  {
    name: 'appointment reason',
    schema: CreateAppointmentDto,
    data: { reason: `Follow-up${NUL}` },
    field: 'reason',
  },
  { name: 'task title', schema: CreateTaskDto, data: { title: `Call${NUL}` }, field: 'title' },
  { name: 'branch name', schema: CreateBranchDto, data: { name: `Vesu${NUL}` }, field: 'name' },
  {
    name: 'offering name',
    schema: CreateOfferingDto,
    data: { name: `Peel${NUL}` },
    field: 'name',
  },
  {
    name: 'invoice contact id',
    schema: CreateInvoiceDto,
    data: { contact_id: `con_${NUL}` },
    field: 'contact_id',
  },
  {
    name: 'stock purchase vendor id',
    schema: CreateStockPurchaseDto,
    data: { stock_vendor_id: `stv_${NUL}` },
    field: 'stock_vendor_id',
  },
  {
    name: 'treatment parameter value',
    schema: CreatePatientTreatmentDto,
    data: { parameters: { fluence: `12${NUL}` } },
    field: 'parameters',
  },
  {
    name: 'recent pick',
    schema: updateMembershipPreferencesDto,
    data: { recent_picks: [`patients:doctor:mem_${NUL}`] },
    field: 'recent_picks',
  },
  {
    name: 'saved view label',
    schema: createMembershipSavedViewDto,
    data: { label: `Mine${NUL}` },
    field: 'label',
  },
  {
    name: 'saved view filter value',
    schema: createMembershipSavedViewDto,
    data: { filters: { q: `ri${NUL}` } },
    field: 'filters',
  },
];

/** The issues `schema` raises on `data`, as `[top-level field, message]`. */
function issuesOf({ schema, data }: { schema: z.ZodType; data: unknown }): [string, string][] {
  const result = schema.safeParse(data);
  return result.success
    ? []
    : result.error.issues.map((issue) => [String(issue.path[0]), issue.message]);
}

/**
 * Every request text that reaches a `text` or `jsonb` column refuses a NUL (U+0000) in its schema —
 * Postgres refuses it, so one that got through answered a 500 — and a required name refuses text
 * made only of invisible characters.
 */
describe('request text checks (NUL and invisible-only text)', () => {
  it.each(NUL_CASES)('refuses a NUL in the $name on its field', ({ schema, data, field }) => {
    expect(issuesOf({ schema, data })).toContainEqual([field, 'errors:validation.nulCharacter']);
  });

  it.each([
    { name: 'value', policy: { session_note: `strict${NUL}` } },
    { name: 'key', policy: { [`session${NUL}`]: true } },
  ])('refuses a NUL in a security setting $name', ({ policy }) => {
    const issues = issuesOf({
      schema: updateOrganizationSettingsDto,
      data: { security_policy: policy },
    });
    expect(issues.map(([field]) => field)).toContain('security_policy');
  });

  it('refuses a NUL in a saved view filter key and at any depth of its value', () => {
    for (const filters of [{ [`q${NUL}`]: 'a' }, { status: ['new', [`b${NUL}`]] }]) {
      const issues = issuesOf({ schema: createMembershipSavedViewDto, data: { filters } });
      expect(issues.map(([field]) => field)).toContain('filters');
    }
  });

  it.each([
    { name: 'organization name', schema: createOrganizationDto, field: 'name' },
    { name: 'contact name', schema: CreateContactDto, field: 'first_name' },
    { name: 'branch name', schema: CreateBranchDto, field: 'name' },
    { name: 'offering name', schema: CreateOfferingDto, field: 'name' },
    { name: 'task title', schema: CreateTaskDto, field: 'title' },
    { name: 'lead notes', schema: CreateLeadDto, field: 'notes' },
  ])('refuses the $name made only of invisible characters', ({ schema, field }) => {
    const refusedFields = issuesOf({ schema, data: { [field]: THREE_ZERO_WIDTH_SPACES } });
    expect(refusedFields.map(([refused]) => refused)).toContain(field);
  });

  it('keeps clinical text with an emoji joined by a zero-width joiner', () => {
    const notes = 'Seen by 👩\u200d⚕️ today';
    expect(UpdatePatientDto.parse({ notes: `  ${notes} ` })).toEqual({ notes });
  });
});
