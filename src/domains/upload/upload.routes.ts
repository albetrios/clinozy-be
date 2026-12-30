import type { FastifyPluginAsync } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { MODERATE_AUTHED_RATE_LIMIT } from '@/shared/middlewares/rate-limit/rate-limit-presets.constants.js';
import { createUploadController } from './upload.controller.js';
import { createUploadDto, uploadPublicIdParamDto } from './upload.dto.js';

/**
 * Fastify plugin mounting upload routes under the upload prefix: presigned URL
 * issue, metadata fetch, server-side confirm, and soft-delete. All routes
 * require authentication and share the moderate authed-user rate limit.
 */
export const uploadRoutesPlugin: FastifyPluginAsync = async (app) => {
  const controller = createUploadController(app.uploadDomain.uploadService);
  const zodApplication = app.withTypeProvider<ZodTypeProvider>();

  zodApplication.post(
    '/',
    {
      onRequest: [app.authenticate],
      config: { idempotencyRequired: true, ...MODERATE_AUTHED_RATE_LIMIT.config },
      schema: {
        summary: 'Request pre-signed upload URL',
        description:
          'Returns a pre-signed S3 URL for direct file upload. Specify the file purpose, content type, and size. An ending in file_name must match content_type (image/jpeg: .jpg, .jpeg or .jfif). An organization upload must target the active organization (with its MFA requirement) and needs UPLOAD_MANAGE there; an organization-file is also admitted by the right to add a file to a record: a patient photo or report, a review, a payment, a contact message. upload_method POST: submit a multipart form to upload_url with every entry of fields, then the file. upload_method PUT: send the file as the body with every entry of headers (the URL signs them). The browser sends the bytes straight to storage, so the bucket CORS must admit the web app origin.',
        tags: ['Upload'],
        body: createUploadDto,
      },
    },
    controller.createUpload,
  );
  zodApplication.get(
    '/:upload_id',
    {
      onRequest: [app.authenticate],
      ...MODERATE_AUTHED_RATE_LIMIT,
      schema: {
        summary: 'Get upload metadata',
        description:
          'Returns metadata for a previously requested upload owned by the authenticated user.',
        tags: ['Upload'],
        params: uploadPublicIdParamDto,
      },
    },
    controller.getUpload,
  );
  zodApplication.post(
    '/:upload_id/confirm',
    {
      onRequest: [app.authenticate],
      ...MODERATE_AUTHED_RATE_LIMIT,
      schema: {
        summary: 'Confirm uploaded object',
        description:
          'Confirms a previously requested upload after the client has PUT the file to the pre-signed URL. Verifies the object exists in storage and marks the upload record complete. An organization upload needs UPLOAD_MANAGE; an organization-file the caller requested needs only what requesting it needed.',
        tags: ['Upload'],
        params: uploadPublicIdParamDto,
      },
    },
    controller.confirmUpload,
  );
  zodApplication.delete(
    '/:upload_id',
    {
      onRequest: [app.authenticate],
      ...MODERATE_AUTHED_RATE_LIMIT,
      schema: {
        summary: 'Delete upload',
        description:
          'Soft-deletes the upload record and removes the object from storage when possible. A file the clinic logo, a profile photo or a clinic record (a patient photo, report or review, a contact activity, a payment) shows is refused with 409 `upload_in_use` (the detail names which) and nothing is deleted — change or remove the logo or profile photo, or take the file off the record, first.',
        tags: ['Upload'],
        params: uploadPublicIdParamDto,
      },
    },
    controller.deleteUpload,
  );
};
