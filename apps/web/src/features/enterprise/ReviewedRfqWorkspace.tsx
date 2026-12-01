'use client';

import {
  IssueReviewedRfq,
  PrepareReviewedRfq,
  PublishRfqScopeTemplate,
  PublishedRfqScopeTemplate,
  ReviewedRfqDraft,
  ReviewedRfqOptions,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';
import { RfqVendorInvitations, RfqVendorQualification } from './RfqVendorInvitations';
import { RfqResponseHistory } from './RfqResponseHistory';
import { RfqClarifications } from './RfqClarifications';
import { RfqDeadlineExtensions } from './RfqDeadlineExtensions';
import { BidExchangeRates } from './BidExchangeRates';

type Draft = z.infer<typeof ReviewedRfqDraft>;
type Template = z.infer<typeof PublishedRfqScopeTemplate>;
type Options = z.infer<typeof ReviewedRfqOptions>;
const receipts = z.object({ items: z.array(ReviewedRfqDraft) });
const templatePath = '/v1/enterprise/bidding/scope-templates';

function formError(cause: unknown) {
  return cause instanceof z.ZodError
    ? (cause.issues[0]?.message ?? 'Check the RFQ fields.')
    : errorHint(cause);
}

export function ReviewedRfqWorkspace({
  projectId,
  keyPrefix,
  onMutated,
  onOpenPackage,
}: {
  projectId: string;
  keyPrefix: readonly unknown[];
  onMutated: () => Promise<unknown>;
  onOpenPackage: (id: string, quoteId: string) => void;
}) {
  const { api } = useApi();
  const canReview = useSession().can('org:settings_update');
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const path = '/v1/enterprise/projects/' + projectId + '/reviewed-rfqs';
  const key = [...keyPrefix, 'reviewed-rfqs'];
  const list = useQuery({
    queryKey: [...key, 'list'],
    queryFn: () => api.get(path, { schema: receipts }),
    enabled: open,
  });
  const options = useQuery({
    queryKey: [...key, 'options'],
    queryFn: () => api.get(path + '/options', { schema: ReviewedRfqOptions }),
    enabled: open && canReview,
  });
  async function refreshed() {
    await Promise.all([cache.invalidateQueries({ queryKey: key }), onMutated()]);
  }
  return (
    <details className="enterprise-stack" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Reviewed RFQs</summary>
      {canReview && open && <BidExchangeRates />}
      {canReview && options.isPending && <p role="status">Loading approved scope sources…</p>}
      {canReview && options.isError && (
        <div>
          <p role="alert">{errorHint(options.error)}</p>
          <button type="button" onClick={() => void options.refetch()}>
            Retry loading RFQ sources
          </button>
        </div>
      )}
      {canReview && options.data && (
        <>
          <RfqScopeTemplateForm
            current={options.data.templates}
            onSaved={() => options.refetch()}
          />
          <RfqDraftForm path={path} options={options.data} onSaved={refreshed} />
          <RfqVendorQualification
            keyPrefix={key}
            templates={options.data.templates}
            onSaved={refreshed}
          />
        </>
      )}
      {open && list.isPending && <p role="status">Loading reviewed RFQs…</p>}
      {list.isError && (
        <div>
          <p role="alert">{errorHint(list.error)}</p>
          <button type="button" onClick={() => void list.refetch()}>
            Retry loading RFQs
          </button>
        </div>
      )}
      {list.data?.items.length === 0 && <p>No reviewed RFQ has been prepared for this project.</p>}
      {list.data?.items.map((row) => (
        <section
          className="enterprise-stack"
          aria-label={row.title + ' reviewed RFQ'}
          key={row.packageId}
        >
          <h4>{row.title}</h4>
          <p>
            {row.trade} · {row.templateName} Revision {row.templateRevision} ·{' '}
            {row.issue ? 'Issue frozen' : 'Draft prepared'}
          </p>
          <p>Responses due {new Date(row.dueAt).toLocaleString()}</p>
          <p>{row.scope}</p>
          <p>{row.allowAlternates ? 'Alternate quotes allowed' : 'Base quotes only'}</p>
          {row.siteVisitRequired && <p>Site visit acknowledgment required</p>}
          <ul aria-label="Pinned plan and specification revisions">
            {row.documents.map(({ versionId, title, version, filename }) => (
              <li key={versionId}>
                <a
                  href={
                    '/v1/enterprise/projects/' +
                    projectId +
                    '/document-versions/' +
                    versionId +
                    '/download'
                  }
                >
                  {title} · Revision {version} · {filename}
                </a>
              </li>
            ))}
          </ul>
          <p>
            Cost codes {row.costCodes.map(({ code, label }) => code + ' · ' + label).join(', ')}
          </p>
          {row.issue && <p>Issue review reason · {row.issue.reason}</p>}
          {canReview && row.issue && (
            <RfqDeadlineExtensions
              path={path + '/' + row.packageId + '/deadline'}
              keyPrefix={[...key, row.packageId]}
            />
          )}
          {canReview && row.issue && (
            <RfqResponseHistory
              path={path + '/' + row.packageId + '/responses'}
              packageId={row.packageId}
              packageRevision={row.packageRevision}
              onPrepared={refreshed}
              onOpenReview={(quoteId) => onOpenPackage(row.packageId, quoteId)}
              queryKey={[...key, row.packageId]}
            />
          )}
          {canReview && row.issue && (
            <RfqClarifications
              path={path + '/' + row.packageId}
              queryKey={[...key, row.packageId]}
            />
          )}
          {canReview && !row.issue && <RfqIssueForm path={path} row={row} onSaved={refreshed} />}
          {canReview && (
            <RfqVendorInvitations
              path={path}
              packageId={row.packageId}
              packageRevision={row.issue ? row.packageRevision : null}
              siteVisitRequired={row.siteVisitRequired}
              keyPrefix={key}
              onRefresh={refreshed}
            />
          )}
        </section>
      ))}
    </details>
  );
}

function RfqScopeTemplateForm({
  current,
  onSaved,
}: {
  current: Template[];
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [tradeId, selectTrade] = useState('');
  const [error, setError] = useState('');
  const prior = current.find((entry) => entry.tradeId === tradeId);
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const publish = useMutation({
    mutationFn: ({
      input,
      revision,
    }: {
      input: z.infer<typeof PublishRfqScopeTemplate>;
      revision: number;
    }) => api.post(templatePath, input, { schema: PublishedRfqScopeTemplate, ifMatch: revision }),
    onSuccess: async (saved) => {
      selectTrade(saved.tradeId);
      await onSaved();
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (publish.isPending) return;
    const form = new FormData(event.currentTarget);
    const revision = prior?.revision ?? 0;
    const draft = {
      tradeId: prior?.tradeId ?? null,
      trade: prior?.trade ?? form.get('trade'),
      name: form.get('templateName'),
      scope: form.get('scope'),
      reason: form.get('reason'),
    };
    const key = JSON.stringify([revision, draft]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    try {
      await publish.mutateAsync({
        input: PublishRfqScopeTemplate.parse({ ...draft, clientRequestId: attempt.current.id }),
        revision,
      });
    } catch (cause) {
      setError(formError(cause));
    }
  }
  return (
    <details>
      <summary>Approve scope templates</summary>
      <label>
        Template trade{' '}
        <select value={tradeId} onChange={(event) => selectTrade(event.target.value)}>
          <option value="">New trade</option>
          {current.map((row) => (
            <option key={row.tradeId} value={row.tradeId}>
              {row.trade} · Revision {row.revision}
            </option>
          ))}
        </select>
      </label>
      <form
        key={tradeId + ':' + (prior?.revision ?? 0)}
        className="enterprise-form"
        aria-label="Publish RFQ scope template"
        onSubmit={(event) => void submit(event)}
      >
        {!prior && (
          <label>
            Approved trade name <input name="trade" required maxLength={100} />
          </label>
        )}
        <label>
          Scope template name{' '}
          <input name="templateName" defaultValue={prior?.name} required maxLength={180} />
        </label>
        <label>
          Template scope{' '}
          <textarea name="scope" defaultValue={prior?.scope} required maxLength={8000} />
        </label>
        <label>
          Template approval reason <textarea name="reason" required maxLength={700} />
        </label>
        {error && <p role="alert">{error}</p>}
        <button type="submit" disabled={publish.isPending}>
          {publish.isPending ? 'Publishing…' : 'Publish scope template'}
        </button>
      </form>
    </details>
  );
}

function RfqDraftForm({
  path,
  options,
  onSaved,
}: {
  path: string;
  options: Options;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [selected, select] = useState('');
  const [scope, setScope] = useState('');
  const [lastSaved, setLastSaved] = useState('');
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const create = useMutation({
    mutationFn: (input: z.infer<typeof PrepareReviewedRfq>) =>
      api.post(path, input, { schema: ReviewedRfqDraft }),
    onSuccess: async (saved) => {
      setLastSaved(saved.title);
      await onSaved();
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (create.isPending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const template = options.templates.find((entry) => entry.id === selected);
    const date = new Date(String(fields.get('dueAt') ?? ''));
    if (!template || !Number.isFinite(date.getTime())) {
      setError('Choose approved scope and a response deadline.');
      return;
    }
    const body = {
      title: fields.get('title'),
      tradeId: template.tradeId,
      templateRevisionId: template.id,
      scope,
      planRevisionIds: fields.getAll('plans'),
      costCodeIds: fields.getAll('codes'),
      dueAt: date.toISOString(),
      allowAlternates: fields.has('allowAlternates'),
      siteVisitRequired: fields.has('siteVisitRequired'),
      autoRemind: fields.has('autoRemind'),
    };
    const key = JSON.stringify(body);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    setLastSaved('');
    try {
      await create.mutateAsync(
        PrepareReviewedRfq.parse({ ...body, clientRequestId: attempt.current.id }),
      );
      form.reset();
      select('');
      setScope('');
    } catch (cause) {
      setError(formError(cause));
    }
  }
  if (!options.templates.length || !options.documents.length || !options.costCodes.length)
    return (
      <p>
        To prepare a reviewed RFQ, approve a trade scope template, approve a scanned plan or
        specification, and configure a project cost code.
      </p>
    );
  return (
    <form
      className="enterprise-form"
      aria-label="Prepare reviewed RFQ"
      onSubmit={(event) => void submit(event)}
    >
      <label>
        RFQ title <input name="title" required maxLength={180} />
      </label>
      <label>
        Approved trade scope{' '}
        <select
          value={selected}
          required
          onChange={(event) => {
            const next = event.target.value;
            select(next);
            setScope(options.templates.find((entry) => entry.id === next)?.scope ?? '');
          }}
        >
          <option value="">Choose approved scope</option>
          {options.templates.map((row) => (
            <option value={row.id} key={row.id}>
              {row.trade} · {row.name} · Revision {row.revision}
            </option>
          ))}
        </select>
      </label>
      <label>
        Work scope{' '}
        <textarea
          value={scope}
          onChange={(event) => setScope(event.target.value)}
          required
          maxLength={8000}
        />
      </label>
      <label>
        Response deadline <input name="dueAt" type="datetime-local" required />
      </label>
      <label>
        <input name="allowAlternates" type="checkbox" /> Allow separate vendor alternates
      </label>
      <label>
        <input name="siteVisitRequired" type="checkbox" /> Require site visit acknowledgment
      </label>
      <label>
        <input name="autoRemind" type="checkbox" defaultChecked /> Send deadline reminders
        <small>Reminders go to invited vendors with an outstanding quote one company calendar day before the deadline.</small>
      </label>
      <fieldset>
        <legend>Approved plan and specification revisions</legend>
        {options.documents.map(({ versionId, title, version, filename }) => (
          <label key={versionId}>
            <input type="checkbox" name="plans" value={versionId} /> {title} · Revision {version} ·{' '}
            {filename}
          </label>
        ))}
      </fieldset>
      <fieldset>
        <legend>Project cost codes</legend>
        {options.costCodes.map(({ id, code, label }) => (
          <label key={id}>
            <input type="checkbox" name="codes" value={id} /> {code} · {label}
          </label>
        ))}
      </fieldset>
      {error && <p role="alert">{error}</p>}
      {lastSaved && <p role="status">Draft saved for {lastSaved}.</p>}
      <button type="submit" disabled={create.isPending}>
        {create.isPending ? 'Preparing…' : 'Prepare reviewed draft'}
      </button>
    </form>
  );
}

function RfqIssueForm({
  path,
  row,
  onSaved,
}: {
  path: string;
  row: Draft;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const issue = useMutation({
    mutationFn: (input: z.infer<typeof IssueReviewedRfq>) =>
      api.post(path + '/' + row.packageId + '/issue', input, {
        schema: ReviewedRfqDraft,
        ifMatch: row.packageRevision,
      }),
    onSuccess: onSaved,
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (issue.isPending) return;
    const reason = new FormData(event.currentTarget).get('reason');
    const key = JSON.stringify([row.packageRevision, reason]);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    try {
      await issue.mutateAsync(
        IssueReviewedRfq.parse({ reason, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(formError(cause));
    }
  }
  return (
    <form
      className="enterprise-form"
      aria-label={'Freeze issue for ' + row.title}
      onSubmit={(event) => void submit(event)}
    >
      <label>
        Issue review reason <textarea name="reason" required minLength={3} maxLength={700} />
      </label>
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={issue.isPending}>
        {issue.isPending ? 'Freezing…' : 'Freeze reviewed issue'}
      </button>
    </form>
  );
}
