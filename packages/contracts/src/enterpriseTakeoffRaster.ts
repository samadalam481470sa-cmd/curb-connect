import { z } from 'zod';
import { ENTERPRISE_DOCUMENT_MAX_BYTES } from './enterpriseDocuments';

export const TAKEOFF_IMAGE_MAX_BYTES = ENTERPRISE_DOCUMENT_MAX_BYTES;
export const UploadTakeoffImageSource = z.strictObject({
  title: z.string().trim().min(1).max(180),
  filename: z.string().trim().min(1).max(200),
  contentBase64: z
    .base64()
    .min(4)
    .max(4 * Math.ceil(TAKEOFF_IMAGE_MAX_BYTES / 3)),
  clientRequestId: z.uuid(),
});
export const TakeoffImageSource = z.object({
  id: z.uuid(),
  title: z.string(),
  filename: z.string(),
  mediaType: z.enum(['image/png', 'image/jpeg']),
  state: z.enum(['queued', 'processing', 'ready', 'rejected', 'failed']),
  errorCode: z
    .enum([
      'scanner_unavailable',
      'infected',
      'invalid_image',
      'storage_unavailable',
      'project_unavailable',
    ])
    .nullable(),
  documentVersionId: z.uuid().nullable(),
  widthPixels: z.number().int().positive().nullable(),
  heightPixels: z.number().int().positive().nullable(),
  revision: z.number().int().positive(),
  createdAt: z.iso.datetime(),
});
export const TakeoffImageSources = z.object({ items: z.array(TakeoffImageSource) });
export const RetryTakeoffImageSource = z.strictObject({ clientRequestId: z.uuid() });
