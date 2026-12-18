// These two routes do not enqueue jobs. Opening chat or applying a private curb draft from
// chat must not cause older, unrelated jobs to run just because the request used POST/PUT.
export function shouldDrainAfterRequest(method: string | undefined, path: string): boolean {
  if (!method || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  if (method === 'POST' && path === '/v1/assistant/ask') return false;
  if (method === 'PUT' && path === '/v1/me/drafts/curb-workspace') return false;
  return true;
}
