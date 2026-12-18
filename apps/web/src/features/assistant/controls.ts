import { getRoute, routePath, type RouteId } from '@fieldline/contracts';

const destinations = {
  dashboard: 'home',
  jobs: 'jobs',
  'job leads': 'permitJobs',
  'permit search': 'permitJobs',
  roofing: 'roof',
  'roof estimator': 'roof',
  'curb estimator': 'curb',
  'curb cutting': 'curb',
  'house builder': 'build',
  'lawn care': 'lawn',
  'concrete dispatch': 'concreteDispatch',
  invoices: 'billing',
} as const satisfies Record<string, RouteId>;

export type AppControl = { routeId: RouteId; lengthFt?: number };

export function readCutLength(value: string | string[] | undefined): number | undefined {
  if (typeof value !== 'string' || !/^\d{1,5}(?:\.\d{1,3})?$/.test(value)) return undefined;
  const length = Number(value);
  return length > 0 && length <= 10000 ? length : undefined;
}

/** Only the typed user message can propose these controls. Model output is never parsed. */
export function proposeControl(input: string): AppControl | undefined {
  const text = input.trim().toLowerCase().replace(/\s+/g, ' ').replace(/[.!]$/, '');
  const destination = /^(?:(?:please|can you|could you) )?(?:open|go to|show me|take me to) (?:the )?(.+)$/.exec(text)?.[1];
  if (destination && Object.hasOwn(destinations, destination)) {
    return { routeId: destinations[destination as keyof typeof destinations] };
  }
  const draft = /^(?:(?:please|can you|could you) )?(?:set|change) (?:the )?curb (?:cut )?length to ([\d.]+) (?:ft|feet)$/.exec(text);
  const lengthFt = readCutLength(draft?.[1]);
  return lengthFt === undefined ? undefined : { routeId: 'curb', lengthFt };
}

export function controlLink(
  control: AppControl,
  can: (route: ReturnType<typeof getRoute>) => boolean,
): { href: string; label: string } | undefined {
  const route = getRoute(control.routeId);
  if (!can(route)) return undefined;
  const path = routePath(control.routeId);
  return control.lengthFt === undefined
    ? { href: path, label: `Open ${route.label}` }
    : { href: `${path}?chatCutLength=${encodeURIComponent(control.lengthFt)}#curb-inputs`, label: 'Review curb length' };
}
