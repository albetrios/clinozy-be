import { env } from '@/shared/config/env.config.js';
import { DEFAULT_FRONTEND_URL } from '@/shared/constants/index.js';

/**
 * The website page a membership notice opens: Settings › Members, which the website opens by hash
 * over any of the clinic's rooms.
 *
 * @remarks
 * Over `/today`, never over the clinic's bare address: that one redirects to the member's home room
 * and drops the hash. A room the reader may not view hands the hash on to one they may.
 */
export const MEMBERS_FRONTEND_PAGE = '/today#settings/organization/members';

/**
 * The absolute website link of a notice's page in its organization:
 * `<FRONTEND_URL>/organization/<slug><page>` — the bell row's `action_url` and the email's button
 * (the email keeps only absolute `http(s)` links).
 *
 * @remarks
 * - **Algorithm:** the slug (URL-encoded) and the page as given, resolved against `FRONTEND_URL` (or
 *   the local default). No slug → the site's root, which the website resolves for the person.
 * - **Failure modes:** none — `FRONTEND_URL` is a validated URL.
 * - **Side effects:** none.
 * - **Notes:** an organization renamed later leaves older links on the old slug.
 */
export function buildNotificationActionUrl({
  slug,
  page,
}: {
  slug: string | null;
  page: string;
}): string {
  const path = slug === null ? '/' : `/organization/${encodeURIComponent(slug)}${page}`;
  return new URL(path, env.FRONTEND_URL ?? DEFAULT_FRONTEND_URL).href;
}
