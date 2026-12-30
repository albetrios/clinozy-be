import type { SupportedLanguage } from '@/shared/constants/i18n.constants.js';

/** Domain event codes the leads rules emit; the notify domain tells the people they name. */
export const LEAD_EVENT = {
  ASSIGNED: 'app.lead.assigned',
} as const;

/**
 * Payload of {@link LEAD_EVENT} `ASSIGNED`: a lead was given to a member by someone else. The leads
 * rules resolve whom to tell, so the notify handler never asks who may open the lead.
 */
export interface LeadAssignedPayload {
  /** Internal user id of the new owner. */
  recipient_user_id: number;
  /** Internal id of the organization the lead is in (the notification's `organization_id`). */
  organization_id: number;
  /** The organization's slug, for the notification's link; `null` when it has none. */
  organization_slug: string | null;
  /** The lead's public id — what the notification opens. */
  lead_public_id: string;
  lead_number: number;
  /** When the lead was given, ISO — with the lead's id the notification's once key. */
  assigned_at: string;
  /** The person the lead is about, for the notification copy. */
  person_name: string;
  /** The organization's default language, which the notification is written in. */
  locale: SupportedLanguage;
}
