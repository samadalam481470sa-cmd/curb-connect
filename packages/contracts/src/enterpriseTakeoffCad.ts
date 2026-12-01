import { z } from 'zod';
import { TakeoffImageSource } from './enterpriseTakeoffRaster';

export const TakeoffCadSource = TakeoffImageSource.omit({
  widthPixels: true,
  heightPixels: true,
}).extend({
  mediaType: z.enum(['application/dxf', 'image/vnd.dwg']),
  errorCode: z
    .enum([
      'scanner_unavailable',
      'infected',
      'invalid_cad',
      'unsupported_cad',
      'cad_too_complex',
      'storage_unavailable',
      'project_unavailable',
    ])
    .nullable(),
  cadWidthPoints: z.number().int().positive().nullable(),
  cadHeightPoints: z.number().int().positive().nullable(),
  cadUnits: z.string().nullable(),
});
export const TakeoffCadSources = z.object({ items: z.array(TakeoffCadSource) });
