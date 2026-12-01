import { z } from 'zod';
import { CurrencyCodeSchema } from './common';
import { BidFxRateSource } from './enterpriseBidFx';

const id = z.uuid();
const scopeCode = z
  .string()
  .trim()
  .min(1)
  .max(48)
  .regex(/^[A-Z0-9][A-Z0-9 ._-]*$/);
const label = z.string().trim().min(2).max(240);
const minor = z.number().int().min(0).max(1_000_000_000_000);
const quantity = z
  .string()
  .regex(/^\d{1,8}(?:\.\d{1,6})?$/)
  .refine((value) => /[1-9]/.test(value), 'Enter a positive quoted quantity.');
export const BidComparisonUnit = z.enum([
  'ea',
  'in',
  'ft',
  'yd',
  'm',
  'sq_in',
  'sq_ft',
  'sq_yd',
  'sq_m',
  'cu_ft',
  'cu_yd',
  'cu_m',
]);
export const BidComparisonLine = z.strictObject({
  scopeCode,
  label,
  quantity: quantity.nullable(),
  unit: BidComparisonUnit,
  unitPriceMinor: minor.nullable(),
});
export const BidComparisonAlternate = z.strictObject({
  scopeCode,
  label,
  amountMinor: z.number().int().min(-1_000_000_000_000).max(1_000_000_000_000).nullable(),
  leadDays: z.number().int().min(0).max(3650).nullable(),
  inclusion: z.enum(['optional', 'included', 'excluded']).optional(),
});
const uniqueCodes = (rows: { scopeCode: string }[]) =>
  new Set(rows.map((row) => row.scopeCode)).size === rows.length;
export const BidComparisonDetails = z.strictObject({
  sourceCurrency: CurrencyCodeSchema,
  sourceBaseMinor: minor.refine((value) => value > 0, 'Enter the quoted base amount.'),
  baseLines: z
    .array(BidComparisonLine)
    .min(1)
    .max(60)
    .refine(uniqueCodes, 'Use a distinct scope code for each line.'),
  taxMinor: minor.nullable(),
  alternates: z
    .array(BidComparisonAlternate)
    .max(30)
    .refine(uniqueCodes, 'Use a distinct alternate code for each entry.'),
  exclusions: z.array(z.string().trim().min(1).max(400)).max(30),
});
export const CompareEnterpriseBidResponses = z.strictObject({
  bidPackageId: id,
  responseRevisionIds: z
    .array(id)
    .min(1)
    .max(8)
    .refine((items) => new Set(items).size === items.length, 'Choose each response once.'),
  normalizeCurrency: CurrencyCodeSchema,
});
const Risk = z.object({
  code: z.enum([
    'breakdown_missing',
    'currency_unavailable',
    'currency_out_of_range',
    'quantity_missing',
    'unit_price_missing',
    'scope_missing',
    'quantity_differs',
    'scope_unit_mismatch',
    'base_mismatch',
    'tax_missing',
    'expired',
    'nonresponsive',
    'alternate_price_missing',
  ]),
  scopeCode: scopeCode.optional(),
});
const normalizedLine = BidComparisonLine.extend({
  normalizedUnit: z.enum(['ea', 'ft', 'sq_ft', 'cu_ft']),
  normalizedQuantity: z
    .string()
    .regex(/^\d+(?:\.\d+)?$/)
    .nullable(),
  lineMinor: z.string().regex(/^\d+$/).nullable(),
});
const comparisonRow = z.object({
  responseRevisionId: id,
  vendorName: z.string(),
  receivedAt: z.iso.datetime(),
  sourceCurrency: CurrencyCodeSchema.nullable(),
  sourceAmountMinor: minor,
  comparableBaseMinor: z.number().int().nonnegative().nullable(),
  conversion: BidFxRateSource.nullable().optional(),
  taxMinor: minor.nullable(),
  quoteTotalWithTaxMinor: z.number().int().nonnegative().nullable(),
  leadDays: z.number().int().nonnegative(),
  validThrough: z.iso.date(),
  qualifications: z.string(),
  lines: z.array(normalizedLine),
  alternates: z.array(BidComparisonAlternate),
  exclusions: z.array(z.string()),
  risks: z.array(Risk),
});
export const EnterpriseBidComparison = z.object({
  bidPackageId: id,
  packageRevision: z.number().int().positive(),
  scope: z.string(),
  normalizeCurrency: CurrencyCodeSchema,
  readAt: z.iso.datetime(),
  responses: z.array(comparisonRow),
});
