'use client';

import {
  BidComparisonUnit,
  CurrencyCodeSchema,
  RFQ_ATTACHMENT_LIMIT,
  RFQ_ATTACHMENT_MAX_BYTES,
  RfqResponse,
  RfqResponseList,
  SubmitRfqResponse,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { parseMoneyInput } from '@fieldline/ui';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi } from '../../lib/session';
import { bidAlternateInclusion, estimatePrice, estimatePriceInput } from '../enterprise/estimateDisplay';

type Quote = z.infer<typeof RfqResponse>;
type Line = Quote['lines'][number];
type Alternate = Quote['alternates'][number];
const includedItems = (value: FormDataEntryValue | null) =>
  String(value ?? '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

function money(value: FormDataEntryValue | undefined | null, currency: string) {
  const result = parseMoneyInput(String(value ?? ''), currency, 'en-US');
  if (!result.ok || result.minor === null || result.minor < 0n)
    throw new Error('Enter a non-negative price for each line and tax amount.');
  return Number(result.minor);
}

function alternateAmount(value: FormDataEntryValue | undefined, currency: string) {
  const parsed = parseMoneyInput(String(value ?? ''), currency, 'en-US', { allowNegative: true });
  if (!parsed.ok) throw new Error('Enter an alternate price adjustment or leave it unquoted.');
  return parsed.minor === null ? null : Number(parsed.minor);
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const stream = new FileReader();
    stream.onload = () => {
      const raw = typeof stream.result === 'string' ? stream.result.split(',')[1] : undefined;
      if (raw) resolve(raw);
      else reject(new Error('The quote attachment could not be read.'));
    };
    stream.onerror = () => reject(new Error('The quote attachment could not be read.'));
    stream.readAsDataURL(file);
  });
}

export function VendorRfqResponses({
  path,
  token,
  respondingOpen,
  allowAlternates,
  siteVisitNeeded,
}: {
  path: string;
  token: string;
  respondingOpen: boolean;
  allowAlternates: boolean;
  siteVisitNeeded: boolean;
}) {
  const { api } = useApi();
  const [draft, setDraft] = useState<{ base: Quote | null; expected: number } | null>(null);
  const [downloadError, setDownloadError] = useState('');
  const [downloading, setDownloading] = useState('');
  const history = useQuery({
    queryKey: ['portal', 'vendor-rfq-responses', path, token],
    queryFn: () => api.post(path + '/history', { token }, { schema: RfqResponseList }),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const latest = history.data?.items[0] ?? null;

  async function download(file: Quote['attachments'][number]) {
    if (downloading) return;
    setDownloadError('');
    setDownloading(file.id);
    try {
      const response = await fetch(path + '/attachments/' + file.id, {
        method: 'POST',
        body: JSON.stringify({ token }),
        headers: { 'content-type': 'application/json' },
        cache: 'no-store',
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
      });
      if (!response.ok) throw new Error('Download unavailable');
      const bytes = await response.arrayBuffer();
      const checksum = Array.from(
        new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        (byte) => byte.toString(16).padStart(2, '0'),
      ).join('');
      if (checksum !== file.sha256) throw new Error('Quote attachment changed');
      const link = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
      const anchor = document.createElement('a');
      anchor.href = link;
      anchor.download = file.filename;
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(link), 1_000);
    } catch {
      setDownloadError('This verified attachment could not be downloaded.');
    } finally {
      setDownloading('');
    }
  }

  return (
    <section aria-label="Your quote and receipt history" className="enterprise-stack">
      <h3>Your quote</h3>
      {history.isPending && <p role="status">Loading your quote history…</p>}
      {history.isError && (
        <div role="alert">
          <p>Your quote history is unavailable.</p>
          <button type="button" onClick={() => void history.refetch()}>
            Retry quote history
          </button>
        </div>
      )}
      {!respondingOpen && (
        <p>The response deadline passed. Contact the buyer to request an extension.</p>
      )}
      {history.isSuccess && respondingOpen && !draft && (
        <button
          type="button"
          onClick={() => setDraft({ base: latest, expected: latest?.revision ?? 0 })}
        >
          {latest ? 'Revise latest quote' : 'Prepare quote'}
        </button>
      )}
      {respondingOpen && draft && (
        <VendorQuoteForm
          path={path}
          token={token}
          base={draft.base}
          allowAlternates={allowAlternates}
          siteVisitNeeded={siteVisitNeeded}
          expected={draft.expected}
          latestRevision={latest?.revision ?? 0}
          onReviewLatest={(expected) => setDraft({ ...draft, expected })}
          onCancel={() => setDraft(null)}
          onRefetch={() => history.refetch()}
          onSaved={async () => {
            await history.refetch();
            setDraft(null);
          }}
        />
      )}
      {history.data?.items.length === 0 && <p>You have no submitted revisions.</p>}
      {history.data?.items.map((quote) => (
        <details key={quote.id}>
          <summary>
            Revision {quote.revision} · {estimatePrice(quote.totalMinor, quote.currency)}
          </summary>
          <p>
            Received {new Date(quote.receivedAt).toLocaleString()} · Receipt {quote.id}
          </p>
          <p>
            Valid through {quote.validUntil} · {quote.leadTimeDays} days lead time
          </p>
          <p>
            Subtotal {estimatePrice(quote.subtotalMinor, quote.currency)} · Tax{' '}
            {estimatePrice(quote.taxMinor, quote.currency)}
          </p>
          <ul aria-label="Your quoted lines">
            {quote.lines.map((line) => (
              <li key={line.scopeCode}>
                {line.scopeCode} · {line.label} · {line.quantity} {line.unit} ×{' '}
                {estimatePrice(line.unitPriceMinor, quote.currency)}
              </li>
            ))}
          </ul>
          {quote.siteVisitConfirmation && (
            <p>{quote.siteVisitConfirmation === 'attended' ? 'Site visit acknowledged' : 'Approved site visit waiver'}</p>
          )}
          {quote.inclusions.length > 0 && <p>Inclusions · {quote.inclusions.join(' · ')}</p>}
          {quote.exclusions.length > 0 && <p>Exclusions · {quote.exclusions.join(' · ')}</p>}
          {quote.alternates.length > 0 && (
            <ul aria-label="Quoted alternates">
              {quote.alternates.map((alternate) => (
                <li key={alternate.scopeCode}>
                  {alternate.scopeCode} · {alternate.label} ·{' '}
                  {alternate.amountMinor === null
                    ? 'Price unquoted'
                    : estimatePrice(alternate.amountMinor, quote.currency)}
                  {' · ' + bidAlternateInclusion[alternate.inclusion ?? 'optional']}
                  {alternate.leadDays !== null && ' · ' + alternate.leadDays + ' days'}
                </li>
              ))}
            </ul>
          )}
          {quote.attachments.map((file) => (
            <button
              type="button"
              key={file.id}
              disabled={Boolean(downloading)}
              onClick={() => void download(file)}
            >
              Download {file.filename}
            </button>
          ))}
        </details>
      ))}
      {downloadError && <p role="alert">{downloadError}</p>}
    </section>
  );
}

function VendorQuoteForm({
  path,
  token,
  base,
  allowAlternates,
  siteVisitNeeded,
  expected,
  latestRevision,
  onReviewLatest,
  onCancel,
  onRefetch,
  onSaved,
}: {
  path: string;
  token: string;
  base: Quote | null;
  allowAlternates: boolean;
  siteVisitNeeded: boolean;
  expected: number;
  latestRevision: number;
  onReviewLatest: (revision: number) => void;
  onCancel: () => void;
  onRefetch: () => Promise<unknown>;
  onSaved: () => Promise<void>;
}) {
  const { api } = useApi();
  const [lines, setLines] = useState<{ id: string; prior?: Line }[]>(
    () => base?.lines.map((line) => ({ id: line.scopeCode, prior: line })) ?? [{ id: 'first' }],
  );
  const [alternates, setAlternates] = useState<{ id: string; prior?: Alternate }[]>(
    () =>
      base?.alternates.map((alternate) => ({ id: alternate.scopeCode, prior: alternate })) ?? [],
  );
  const [error, setError] = useState('');
  const [preparing, setPreparing] = useState(false);
  const reading = useRef(false);
  const attempt = useRef<{ input: string; id: string } | null>(null);
  const send = useMutation({
    mutationFn: (input: z.infer<typeof SubmitRfqResponse>) =>
      api.post(path, input, { schema: RfqResponse }),
    onSuccess: onSaved,
  });
  const stale = expected !== latestRevision;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (send.isPending || reading.current || stale) return;
    reading.current = true;
    setPreparing(true);
    setError('');
    try {
      const data = new FormData(event.currentTarget);
      const currency = CurrencyCodeSchema.parse(
        String(data.get('currency') ?? '')
          .trim()
          .toUpperCase(),
      );
      const labels = data.getAll('label');
      const quantities = data.getAll('quantity');
      const units = data.getAll('unit');
      const prices = data.getAll('price');
      const rows = data.getAll('scopeCode').map((scopeCode, index) => ({
        scopeCode: String(scopeCode).trim().toUpperCase(),
        label: labels[index],
        quantity: quantities[index],
        unit: units[index],
        unitPriceMinor: money(prices[index], currency),
      }));
      const alternateLabels = data.getAll('alternateLabel');
      const alternatePrices = data.getAll('alternatePrice');
      const alternateLeadDays = data.getAll('alternateLeadDays');
      const alternateInclusions = data.getAll('alternateInclusion');
      const alternateRows = data.getAll('alternateCode').map((code, index) => ({
        scopeCode: String(code).trim().toUpperCase(),
        label: alternateLabels[index],
        amountMinor: alternateAmount(alternatePrices[index], currency),
        leadDays: alternateLeadDays[index] ? Number(alternateLeadDays[index]) : null,
        inclusion: alternateInclusions[index],
      }));
      const files = data
        .getAll('attachments')
        .filter((file): file is File => file instanceof File && !!file.name);
      if (
        files.length > RFQ_ATTACHMENT_LIMIT ||
        files.some(({ size }) => !size || size > RFQ_ATTACHMENT_MAX_BYTES)
      )
        throw new Error('Choose up to three PDF attachments of 2 MiB each.');
      const attachments = await Promise.all(
        files.map(async (file) => ({ filename: file.name, contentBase64: await readFile(file) })),
      );
      const input = {
        expectedRevision: expected,
        currency,
        lines: rows,
        ...(alternateRows.length && { alternates: alternateRows }),
        ...(data.has('siteVisitAttended') && { siteVisitAttended: true }),
        taxMinor: money(data.get('tax') ?? '0', currency),
        leadTimeDays: Number(data.get('leadDays')),
        validUntil: data.get('validUntil'),
        inclusions: includedItems(data.get('inclusions')),
        exclusions: includedItems(data.get('exclusions')),
        attachments,
      };
      const fingerprint = JSON.stringify(input);
      if (attempt.current?.input !== fingerprint)
        attempt.current = { input: fingerprint, id: crypto.randomUUID() };
      await send.mutateAsync(
        SubmitRfqResponse.parse({ ...input, token, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Review the quote.')
          : isApiError(cause)
            ? errorHint(cause)
            : cause instanceof Error
              ? cause.message
              : 'The quote could not be submitted.',
      );
      if (isApiError(cause) && cause.status === 412) await onRefetch();
    } finally {
      reading.current = false;
      setPreparing(false);
    }
  }
  const busy = preparing || send.isPending;
  return (
    <form
      aria-label="Submit your quote"
      className="enterprise-form"
      onSubmit={(event) => void submit(event)}
    >
      <label>
        Currency code{' '}
        <input name="currency" defaultValue={base?.currency ?? 'USD'} required maxLength={3} />
      </label>
      {lines.map(({ id, prior }, index) => (
        <fieldset key={id}>
          <legend>Quote line {index + 1}</legend>
          <label>
            Scope code{' '}
            <input name="scopeCode" defaultValue={prior?.scopeCode} required maxLength={48} />
          </label>
          <label>
            Line description{' '}
            <input name="label" defaultValue={prior?.label} required maxLength={240} />
          </label>
          <label>
            Quantity{' '}
            <input name="quantity" defaultValue={prior?.quantity} inputMode="decimal" required />
          </label>
          <label>
            Unit{' '}
            <select name="unit" defaultValue={prior?.unit ?? 'ea'}>
              {BidComparisonUnit.options.map((unit) => (
                <option key={unit} value={unit}>
                  {unit}
                </option>
              ))}
            </select>
          </label>
          <label>
            Unit price{' '}
            <input
              name="price"
              defaultValue={prior && estimatePriceInput(prior.unitPriceMinor, base!.currency)}
              required
              inputMode="decimal"
            />
          </label>
          {lines.length > 1 && (
            <button
              type="button"
              disabled={busy}
              onClick={() => setLines(lines.filter((line) => line.id !== id))}
            >
              Remove line {index + 1}
            </button>
          )}
        </fieldset>
      ))}
      <button
        type="button"
        disabled={busy || lines.length >= 60}
        onClick={() => setLines([...lines, { id: crypto.randomUUID() }])}
      >
        Add quote line
      </button>
      {allowAlternates && alternates.map(({ id, prior }, index) => (
        <fieldset key={id} disabled={busy}>
          <legend>Alternate {index + 1}</legend>
          <label>
            Alternate scope code
            <input name="alternateCode" defaultValue={prior?.scopeCode} required maxLength={48} />
          </label>
          <label>
            Alternate description
            <input name="alternateLabel" defaultValue={prior?.label} required maxLength={240} />
          </label>
          <label>
            Alternate scope inclusion
            <select name="alternateInclusion" defaultValue={prior?.inclusion ?? 'optional'}>
              {Object.entries(bidAlternateInclusion).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </label>
          <label>
            Alternate price adjustment
            <input
              name="alternatePrice"
              inputMode="decimal"
              defaultValue={
                prior?.amountMinor != null && base
                  ? estimatePriceInput(prior.amountMinor, base.currency)
                  : undefined
              }
            />
          </label>
          <label>
            Alternate lead time in days
            <input
              name="alternateLeadDays"
              type="number"
              min={0}
              max={3650}
              defaultValue={prior?.leadDays ?? undefined}
            />
          </label>
          <button
            type="button"
            onClick={() => setAlternates((previous) => previous.filter((item) => item.id !== id))}
          >
            Remove alternate {index + 1}
          </button>
        </fieldset>
      ))}
      {allowAlternates && (
        <button
          type="button"
          disabled={busy || alternates.length >= 30}
          onClick={() => setAlternates((previous) => [...previous, { id: crypto.randomUUID() }])}
        >
          Add alternate
        </button>
      )}
      <label>
        Tax amount{' '}
        <input
          name="tax"
          defaultValue={base ? estimatePriceInput(base.taxMinor, base.currency) : '0'}
          required
          inputMode="decimal"
        />
      </label>
      <label>
        Lead time in days{' '}
        <input
          name="leadDays"
          type="number"
          required
          min={0}
          max={3650}
          defaultValue={base?.leadTimeDays}
        />
      </label>
      <label>
        Quote valid through{' '}
        <input name="validUntil" type="date" required defaultValue={base?.validUntil} />
      </label>
      {siteVisitNeeded && (
        <label>
          <input name="siteVisitAttended" type="checkbox" required /> I attended the required site visit
        </label>
      )}
      <label>
        Inclusions, one per line{' '}
        <textarea name="inclusions" defaultValue={base?.inclusions.join('\n')} maxLength={12000} />
      </label>
      <label>
        Exclusions, one per line{' '}
        <textarea name="exclusions" defaultValue={base?.exclusions.join('\n')} maxLength={12000} />
      </label>
      <label>
        PDF quote attachments{' '}
        <input name="attachments" type="file" accept="application/pdf,.pdf" multiple />
      </label>
      {stale && (
        <p role="status">
          A newer quote revision was saved. Review its receipt below before submitting this draft.
        </p>
      )}
      {stale && (
        <button type="button" disabled={busy} onClick={() => onReviewLatest(latestRevision)}>
          Continue after reviewing the latest revision
        </button>
      )}
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={busy || stale}>
        {busy ? 'Submitting…' : 'Submit quote revision'}
      </button>
      <button type="button" disabled={busy} onClick={onCancel}>
        Cancel
      </button>
    </form>
  );
}
