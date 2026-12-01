import { createHash } from 'node:crypto';
import { US_STATES } from '@fieldline/us-buildings';

function region(code: string, name: string) {
  const bytes = createHash('sha256')
    .update('fieldpro-vendor-service-region:' + code)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6]! & 0x0f) | 0x80;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  const id = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
  return { id, code, name };
}

const canadianSubdivisions = [
  ['AB', 'Alberta'],
  ['BC', 'British Columbia'],
  ['MB', 'Manitoba'],
  ['NB', 'New Brunswick'],
  ['NL', 'Newfoundland and Labrador'],
  ['NS', 'Nova Scotia'],
  ['NT', 'Northwest Territories'],
  ['NU', 'Nunavut'],
  ['ON', 'Ontario'],
  ['PE', 'Prince Edward Island'],
  ['QC', 'Quebec'],
  ['SK', 'Saskatchewan'],
  ['YT', 'Yukon'],
] as const;

export const vendorServiceRegions = [
  ...US_STATES.map(({ abbr, name }) => region('US-' + abbr, name)),
  region('US-DC', 'District of Columbia'),
  ...canadianSubdivisions.map(([abbr, name]) => region('CA-' + abbr, name)),
].sort((a, b) => a.name.localeCompare(b.name, 'en-US'));
