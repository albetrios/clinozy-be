import type { UploadPurpose, UploadTarget } from './upload.constants.js';

/** What an organization upload's authorization is asked for: where, and whether a record's right will do. */
export interface UploadOrganizationAuthorization {
  organizationPublicId: string;
  /** The caller's own `organization-file`, being sent: never a logo, a read, a delete, or another's. */
  isOwnRecordFile: boolean;
}

/**
 * Who acts on an upload: the user, their active organization (`null` in their personal space), and
 * the route's organization authorization.
 *
 * @remarks
 * `authorizeOrganization` is called for every organization upload — creating one, and reading,
 * confirming or deleting one — and admits only the active organization, checked exactly as every
 * organization route checks a permission (`upload:manage` through `assertOrganizationPermission`:
 * API-key scopes, the organization's MFA requirement, a deny audit row). A service-side permission
 * lookup used to skip the MFA requirement. With `isOwnRecordFile` — a file for a clinic record that
 * the caller sends, or sent — the right to add a file to a record is enough
 * (`RECORD_FILE_WRITER_CODES`).
 */
export interface UploadPrincipal {
  userPublicId: string;
  organizationPublicId: string | null;
  authorizeOrganization: (options: UploadOrganizationAuthorization) => Promise<void>;
}

/** Validated payload accepted by {@link UploadService.createUpload}; mirrors {@link createUploadDto}. */
export interface CreateUploadInput {
  purpose: UploadPurpose;
  for: UploadTarget;
  organization_id?: string;
  content_type: string;
  file_name: string;
  file_size: number;
}

/**
 * Response body returned by `POST /api/v1/uploads` — presigned URL plus final attach key and
 * expiry metadata.
 */
export interface UploadCreateOutput {
  id: string;
  upload_url: string;
  /** Final storage key to pass to attach endpoints after `POST /confirm` succeeds. */
  key: string;
  expires_at: string;
  /**
   * Upload method. `PUT` → send the file as the body to `upload_url`. `POST` → submit a
   * multipart form to `upload_url` with `fields` plus the file (S3 enforces content-length-range).
   */
  upload_method: 'PUT' | 'POST';
  /** Present only for `POST` uploads: hidden form fields to submit alongside the file. */
  fields?: Record<string, string>;
  /**
   * Present only for `PUT` uploads: the request headers the PUT must carry — the URL signs them,
   * so a PUT without them is refused by storage.
   */
  headers?: Record<string, string>;
}

/** Response body for the upload metadata endpoints (`GET`, `POST /confirm`). */
export interface UploadDetailOutput {
  id: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  status: string;
  storage_provider: string;
  organization_id: string | null;
  created_at: string;
  updated_at: string;
}
