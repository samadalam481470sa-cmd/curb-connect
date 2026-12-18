import { describe, expect, it } from 'vitest';
import { shouldDrainAfterRequest } from './opportunistic-drain';

describe('opportunistic Vercel job drain', () => {
  it('does not run unrelated jobs on chat, private curb saves or read-only requests', () => {
    expect(shouldDrainAfterRequest('POST', '/v1/assistant/ask')).toBe(false);
    expect(shouldDrainAfterRequest('PUT', '/v1/me/drafts/curb-workspace')).toBe(false);
    for (const method of ['GET', 'HEAD', 'OPTIONS']) expect(shouldDrainAfterRequest(method, '/v1/me')).toBe(false);
  });
  it('preserves existing behavior for other actions', () => {
    expect(shouldDrainAfterRequest('POST', '/v1/invitations')).toBe(true);
    expect(shouldDrainAfterRequest('PUT', '/v1/me/drafts/house-builder')).toBe(true);
  });
});
