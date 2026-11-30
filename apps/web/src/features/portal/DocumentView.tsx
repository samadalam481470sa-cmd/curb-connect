'use client';

// The customer's document page, opened from a tracked view link a contractor shared (or the
// email call-to-action, which redirects here). No account: the token in the URL fragment
// (#t=...) is the credential and never reaches server logs. Opening the page records the
// open on the contractor's side; the customer can sign with a typed-name attestation when
// the document is signable.
import { BRAND, PublicDocumentSchema, type PublicDocument } from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { errorHint, isApiError } from '../../lib/api';
import { formatDate, formatDateTime, formatMoney } from '../../lib/format';
import { useApi } from '../../lib/session';
import { prettyStatus } from '../builderOps/shared';
import { tokenFromHash } from '../jobs/customerStatus';

export function DocumentView() {
  const { api } = useApi();
  // undefined = not read yet (first render), null = no usable token in the link.
  const [token, setToken] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    const read = () => setToken(tokenFromHash(window.location.hash));
    read();
    window.addEventListener('hashchange', read);
    return () => window.removeEventListener('hashchange', read);
  }, []);

  const documentQuery = useQuery({
    queryKey: ['portal', 'document', token],
    queryFn: () => api.post('/v1/portal/document', { token }, { schema: PublicDocumentSchema }),
    enabled: Boolean(token),
    retry: (count, error) => count < 2 && !(isApiError(error) && error.status < 500),
  });

  let body;
  if (token === undefined || (token && documentQuery.isPending)) {
    body = (
      <div className="js-public__state" role="status">
        <span className="js-spinner" aria-hidden="true" />
        <p>Loading your document…</p>
      </div>
    );
  } else if (
    !token ||
    (documentQuery.error && isApiError(documentQuery.error) && documentQuery.error.status === 404)
  ) {
    body = (
      <div className="js-public__state" role="alert">
        <h1>This link isn&apos;t working</h1>
        <p>
          The document link may have expired or been turned off. Ask the company that sent it for
          a new link.
        </p>
      </div>
    );
  } else if (documentQuery.error) {
    body = (
      <div className="js-public__state" role="alert">
        <h1>We couldn&apos;t load your document</h1>
        <p className="web-error">{errorHint(documentQuery.error)}</p>
        <button
          type="button"
          className="cc-btn cc-btn--primary"
          onClick={() => void documentQuery.refetch()}
        >
          Try again
        </button>
      </div>
    );
  } else if (documentQuery.data) {
    body = <DocumentBody doc={documentQuery.data} token={token} />;
  }

  return (
    <main id="fl-main" className="js-public" tabIndex={-1}>
      <div className="js-public__card">{body}</div>
      <p className="js-public__brand web-small">
        Powered by <strong>{BRAND.name}</strong>
      </p>
    </main>
  );
}

function DocumentBody({ doc, token }: { doc: PublicDocument; token: string }) {
  const { api } = useApi();
  const [signedDoc, setSignedDoc] = useState<PublicDocument | null>(null);
  const [signerName, setSignerName] = useState(doc.recipientName ?? '');
  const [typedSignature, setTypedSignature] = useState('');
  const [consent, setConsent] = useState(false);
  const [signError, setSignError] = useState<string | null>(null);

  const sign = useMutation({
    mutationFn: () =>
      api.post(
        '/v1/portal/document/sign',
        {
          token,
          signerName: signerName.trim(),
          typedSignature: typedSignature.trim(),
          consent: true as const,
        },
        { schema: PublicDocumentSchema },
      ),
    onSuccess: (next) => {
      setSignedDoc(next);
      setSignError(null);
    },
    onError: (error) => setSignError(errorHint(error)),
  });

  const shown = signedDoc ?? doc;
  const money = (minor: number) =>
    formatMoney({ amountMinor: minor, currency: shown.currency }, 'en-US');
  const kindLabel =
    shown.subjectType === 'invoice'
      ? 'Invoice'
      : shown.subjectType === 'proposal'
        ? 'Proposal'
        : 'Estimate';

  const onSign = (event: FormEvent) => {
    event.preventDefault();
    if (!signerName.trim() || !typedSignature.trim() || !consent) return;
    sign.mutate();
  };

  return (
    <>
      <header className="js-public__hero">
        <p className="js-eyebrow">{shown.company.name}</p>
        <h1>
          {kindLabel} {shown.number}
        </h1>
        {shown.subjectType === 'proposal' && shown.title ? <p>{shown.title}</p> : null}
        <p className="web-muted">
          {shown.recipientName ? `Prepared for ${shown.recipientName} · ` : ''}
          {prettyStatus(shown.status)}
          {shown.issuedOn ? ` · Issued ${formatDate(shown.issuedOn, 'en-US')}` : ''}
          {shown.dueOn ? ` · Due ${formatDate(shown.dueOn, 'en-US')}` : ''}
          {shown.expiresOn ? ` · Valid through ${formatDate(shown.expiresOn, 'en-US')}` : ''}
        </p>
        <div className="js-public__now">
          <span className="js-public__now-label">Total</span>
          <strong>{money(shown.totalMinor)}</strong>
          {shown.amountPaidMinor !== null && shown.amountPaidMinor > 0 ? (
            <span className="web-muted web-small">{money(shown.amountPaidMinor)} paid so far</span>
          ) : null}
        </div>
      </header>

      {shown.memo ? (
        <section className="js-public__updates" aria-label="Details">
          <p>{shown.memo}</p>
        </section>
      ) : null}

      {shown.lines.length > 0 ? (
        <section className="js-public__updates" aria-label="Line items">
          <h2>Line items</h2>
          <ul>
            {shown.lines.map((line, index) => (
              <li key={index}>
                {line.description} — {line.quantity} × {money(line.unitPriceMinor)} ={' '}
                {money(line.amountMinor)}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {shown.options.length > 0 ? (
        <section className="js-public__updates" aria-label="Options">
          <h2>Options</h2>
          <ul>
            {shown.options.map((option) => (
              <li key={option.id}>
                {option.label} ({prettyStatus(option.kind)}) — {money(option.amountMinor)}
                {option.isDefault ? ' · included' : ''}
                {option.description ? (
                  <span className="web-muted"> — {option.description}</span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {shown.signedAt ? (
        <section className="js-public__updates" aria-label="Signature">
          <h2>Signed</h2>
          <p>
            Signed {formatDateTime(shown.signedAt, 'en-US')}
            {shown.signerName ? ` by ${shown.signerName}` : ''}. Thank you.
          </p>
        </section>
      ) : shown.signable ? (
        <section className="js-public__updates" aria-labelledby="js-sign-title">
          <h2 id="js-sign-title">Sign this {kindLabel.toLowerCase()}</h2>
          <p className="web-muted">
            Type your full name to sign. Your typed name is recorded as your signature along with
            the exact terms shown above.
          </p>
          <form onSubmit={onSign}>
            <label>
              Your full name
              <input
                className="fl-input"
                value={signerName}
                onChange={(e) => setSignerName(e.target.value)}
                autoComplete="name"
                required
              />
            </label>
            <label>
              Type your name to sign
              <input
                className="fl-input"
                value={typedSignature}
                onChange={(e) => setTypedSignature(e.target.value)}
                required
              />
            </label>
            <label style={{ display: 'block' }}>
              <input
                type="checkbox"
                checked={consent}
                onChange={(e) => setConsent(e.target.checked)}
                required
              />{' '}
              I agree that typing my name counts as my signature.
            </label>
            {signError ? <p className="web-error">{signError}</p> : null}
            <button
              type="submit"
              className="cc-btn cc-btn--primary"
              disabled={
                sign.isPending || !signerName.trim() || !typedSignature.trim() || !consent
              }
            >
              {sign.isPending ? 'Signing…' : 'Sign'}
            </button>
          </form>
        </section>
      ) : null}

      <p className="web-muted web-small js-public__foot">
        This private link works until {formatDate(shown.expiresAt, 'en-US')}. Please don&apos;t
        share it publicly. Questions? Contact {shown.company.name}.
      </p>
    </>
  );
}
