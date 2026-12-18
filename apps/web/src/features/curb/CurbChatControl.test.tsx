import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppFrame } from '../../components/shell/AppFrame';
import { json, makeMe, renderWithApp, scriptedFetch } from '../../test/helpers';
import { CurbWorkspace } from './CurbWorkspace';
import { DEFAULT_CURB_INPUTS, SAMPLE_CURB_RATES } from './curbEstimate';

describe('curb chat control', () => {
  it.each([false, true])('requires explicit confirmation and preserves measured evidence (has readings: %s)', async (hasReadings) => {
    const value = { input: { ...DEFAULT_CURB_INPUTS, cutLengthFt: 24 }, rates: SAMPLE_CURB_RATES, ratesEdited: false,
      readings: hasReadings ? [{ id: 'probe-1', stationFt: 8, depthIn: 12, method: 'core',
        recordedAt: '2026-12-18T00:00:00Z', note: '' }] : [] };
    const draft = { key: 'curb-workspace', value, revision: 4, updatedAt: '2026-12-18T00:00:00Z' };
    const { fetch, calls } = scriptedFetch({
      'GET /v1/me': json(makeMe()),
      'GET /v1/me/drafts/curb-workspace': json(draft),
      'PUT /v1/me/drafts/curb-workspace': json({ ...draft, revision: 5 }),
    });
    renderWithApp(<AppFrame><CurbWorkspace chatCutLength={28} /></AppFrame>, { fetch });
    const review = await screen.findByRole('region', { name: 'Review proposed curb length' });
    await within(review).findByText('Current length: 24 ft. Proposed length: 28 ft.');
    const apply = within(review).getByRole('button', { name: 'Apply to draft' }) as HTMLButtonElement;
    expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    expect(apply.disabled).toBe(hasReadings);
    if (hasReadings) {
      fireEvent.click(within(review).getByRole('button', { name: 'Dismiss' }));
      expect(screen.queryByRole('region', { name: 'Review proposed curb length' })).toBeNull();
      expect(calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
    } else {
      fireEvent.click(apply);
      await waitFor(() => expect(calls.find((c) => c.method === 'PUT')?.body).toMatchObject({
        expectedRevision: 4, value: { input: { cutLengthFt: 28 }, rates: SAMPLE_CURB_RATES, readings: [] },
      }), { timeout: 3000 });
    }
  });
});
