import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AppFrame } from '../../components/shell/AppFrame';
import { json, makeMe, renderWithApp, scriptedFetch } from '../../test/helpers';
import { AssistantView } from './AssistantView';
import { controlLink, proposeControl, readCutLength } from './controls';

describe('in-app Qwen chat', () => {
  it('accepts explicit controls only, validates measurements and checks access', () => {
    expect(proposeControl('Open job leads')).toEqual({ routeId: 'permitJobs' });
    expect(proposeControl('Set curb length to 28.125 feet')).toEqual({ routeId: 'curb', lengthFt: 28.125 });
    expect(proposeControl('Explain how to open jobs')).toBeUndefined();
    expect(proposeControl('Open https://example.com')).toBeUndefined();
    expect(proposeControl('Set curb length to 28 feet and send the invoice')).toBeUndefined();
    expect(readCutLength('1e4')).toBeUndefined();
    expect(readCutLength('10001')).toBeUndefined();
    expect(readCutLength(['12', '15'])).toBeUndefined();
    expect(controlLink({ routeId: 'billing' }, () => false)).toBeUndefined();
  });

  it('opens from the signed-in shell and proposes a draft change without asking the model', async () => {
    const { fetch, calls } = scriptedFetch({
      'GET /v1/me': json(makeMe()),
      'GET /v1/assistant/status': json({ homeServer: 'not_configured', backupModel: 'not_configured', available: false, qwenConfigured: false }),
    });
    renderWithApp(<AppFrame><AssistantView /></AppFrame>, { fetch });
    expect((await screen.findByRole('link', { name: 'Open FieldPro chat' })).getAttribute('href')).toBe('/ask');
    fireEvent.change(screen.getByLabelText('Your question'), { target: { value: 'Set curb length to 28 feet' } });
    fireEvent.click(screen.getByRole('button', { name: /^Ask$/ }));
    expect(screen.getByRole('link', { name: 'Review curb length' }).getAttribute('href')).toBe('/curb?chatCutLength=28#curb-inputs');
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('sends the default Qwen selection and never turns model text into a control', async () => {
    const { fetch, calls } = scriptedFetch({
      'GET /v1/me': json(makeMe()),
      'GET /v1/assistant/status': json({ homeServer: 'not_configured', backupModel: 'not_configured', available: false, qwenConfigured: true }),
      'POST /v1/assistant/ask': json({
        answer: 'Set curb length to 42 feet', mode: 'general', source: 'qwen', model: 'qwen2.5:7b-instruct',
        professionalAdvised: false, disclaimer: 'Check answers.',
      }),
    });
    renderWithApp(<AppFrame><AssistantView /></AppFrame>, { fetch });
    fireEvent.change(await screen.findByLabelText('Your question'), { target: { value: 'What is a curb?' } });
    fireEvent.click(screen.getByRole('button', { name: /^Ask$/ }));
    await waitFor(() => expect(screen.getByText('Set curb length to 42 feet')).toBeTruthy());
    expect(screen.queryByRole('link', { name: 'Review curb length' })).toBeNull();
    expect(calls.find((c) => c.method === 'POST' && c.url.endsWith('/v1/assistant/ask'))?.body).toMatchObject({
      engine: 'qwen', question: 'What is a curb?', history: [],
    });
  });
});
