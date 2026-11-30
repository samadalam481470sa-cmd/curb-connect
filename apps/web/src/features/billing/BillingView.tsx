'use client';

// Workstreams 07-09: outgoing invoices, received bills and the ledger, in one screen.
//
// The two sides are deliberately separate: "Sent" is this company's receivable record and
// "Received" is another company's invoice, frozen as it arrived. Every action is guarded by the
// same permission the API enforces, and a refusal is explained rather than hidden (PLT-015 A).
import {
  MAILBOX_PROVIDER_LABEL,
  MailAddressSchema,
  type Bill,
  type Connection,
  type IssuedInvoice,
  type MailboxList,
  type NetworkProject,
} from '@fieldline/contracts';
import {
  Button,
  Checkbox,
  DataTable,
  EmptyState,
  Field,
  Select,
  StatusPill,
  TextInput,
  useToast,
  type DataTableColumn,
} from '@fieldline/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { InvoiceOperations } from './InvoiceOperations';
import {
  loadAutoSend,
  recipientEmailFor,
  rememberRecipientEmail,
  saveAutoSend,
} from './invoicePrefs';
import Link from 'next/link';
import { useEffect, useState, type FormEvent } from 'react';
import { ErrorNotice, GuardedButton, PageHeader } from '../../components/common';
import { RouteGate } from '../../components/RouteGate';
import { errorHint, newIdempotencyKey } from '../../lib/api';
import { useDisplay } from '../../lib/display';
import { formatDate, formatDateTime, formatMoney } from '../../lib/format';
import { orgKey, useApi, useSession } from '../../lib/session';

/** Dollars typed by a person -> integer cents. Rounds once, at the boundary. */
export function parseMoneyInput(value: string): number | null {
  const cleaned = value.replace(/[$,\s]/g, '');
  if (!/^\d+(\.\d{0,2})?$/.test(cleaned)) return null;
  return Math.round(Number(cleaned) * 100);
}

function todayPlusDays(days: number): string {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date.toISOString().slice(0, 10);
}

export function BillingView({ routeId = 'billing' }: { routeId?: 'billing' | 'billing.bills' }) {
  return (
    <RouteGate routeId={routeId}>
      <BillingContent focus={routeId === 'billing.bills' ? 'bills-heading' : null} />
    </RouteGate>
  );
}

function BillingContent({ focus }: { focus: string | null }) {
  const { endpoints } = useApi();
  const session = useSession();
  const display = useDisplay();
  const queryClient = useQueryClient();
  const invoicesKey = orgKey(session.orgId, 'billing', 'invoices');
  const billsKey = orgKey(session.orgId, 'billing', 'bills');
  const ledgerKey = orgKey(session.orgId, 'billing', 'ledger');
  const connectionsKey = orgKey(session.orgId, 'network', 'connections');
  const projectsKey = orgKey(session.orgId, 'network', 'projects');

  const invoices = useQuery({
    queryKey: invoicesKey,
    queryFn: () => endpoints.invoices(),
    // While an invoice email waits for the worker, refresh so "Queued" turns into "Emailed".
    refetchInterval: (query) =>
      query.state.data?.items.some((i) => i.email?.status === 'queued') ? 5_000 : false,
  });
  const bills = useQuery({ queryKey: billsKey, queryFn: () => endpoints.bills() });
  const ledger = useQuery({
    queryKey: ledgerKey,
    queryFn: () => endpoints.ledger(),
    enabled: session.check('ledger:read').allowed,
  });
  const connections = useQuery({
    queryKey: connectionsKey,
    queryFn: () => endpoints.connections(),
  });
  const projects = useQuery({ queryKey: projectsKey, queryFn: () => endpoints.networkProjects() });
  const canEmail = session.check('mailbox:manage_own').allowed;
  const mailboxes = useQuery({
    queryKey: orgKey(session.orgId, 'mailboxes'),
    queryFn: () => endpoints.mailboxes(),
    enabled: canEmail,
  });

  const activePartners = (connections.data?.items ?? []).filter(
    (c) => c.status === 'active' && c.scopes.includes('invoices'),
  );
  const [selectedBillId, setSelectedBillId] = useState<string | null>(null);
  const selectedBill = (bills.data?.items ?? []).find((b) => b.id === selectedBillId) ?? null;

  // /billing/bills opens at the bills other companies sent you.
  useEffect(() => {
    if (focus) document.getElementById(focus)?.scrollIntoView({ block: 'start' });
  }, [focus]);

  const refreshAll = () => {
    void queryClient.invalidateQueries({ queryKey: invoicesKey });
    void queryClient.invalidateQueries({ queryKey: billsKey });
    void queryClient.invalidateQueries({ queryKey: ledgerKey });
  };

  return (
    <>
      <div className="cc-invoice-dashboard-link">
        <Link href="/invoice-dashboard" className="cc-btn cc-btn--primary">
          + New invoice
        </Link>
        <Link href="/billing/imports" className="cc-btn">
          Import invoices (bulk)
        </Link>
        <Link href="/analysis" className="cc-btn">
          Analysis
        </Link>
      </div>
      <PageHeader
        title="Billing"
        description="Your invoice history: every invoice you saved or sent (to customers and to connected companies), the bills other companies sent you, and the ledger. Make new invoices in the Invoice Dashboard."
      />

      <nav aria-label="Billing sections" className="web-actions">
        <a className="cc-btn" href="#sent-heading">Invoices out</a>
        <Link className="cc-btn" href="/billing/bills">Bills received</Link>
        <a className="cc-btn" href="#ledger-heading">Ledger</a>
      </nav>

      <section aria-labelledby="sent-heading" className="web-section">
        <h2 id="sent-heading">Invoices out (history)</h2>
        <p className="web-muted">
          To bill a customer, use <Link href="/invoice-dashboard">+ New invoice</Link>. The form
          below is only for invoicing another company connected to you in{' '}
          <Link href="/network">Network</Link>.
        </p>
        <IssueInvoiceForm
          partners={activePartners}
          projects={projects.data?.items ?? []}
          mailboxes={mailboxes.data ?? null}
          onIssued={refreshAll}
        />
        {invoices.error ? (
          <ErrorNotice
            error={invoices.error}
            title="Invoices could not be loaded"
            onRetry={() => void invoices.refetch()}
          />
        ) : (
          <SentInvoiceTable
            invoices={invoices.data?.items ?? []}
            loading={invoices.isPending}
            onChanged={refreshAll}
          />
        )}
      </section>

      <InvoiceOperations
        invoices={invoices.data?.items ?? []}
        companyName={
          session.me.memberships.find((membership) => membership.orgId === session.orgId)
            ?.orgDisplayName ?? 'Company'
        }
      />

      <section aria-labelledby="bills-heading" className="web-section">
        <h2 id="bills-heading">Invoices in (bills you received)</h2>
        {bills.error ? (
          <ErrorNotice
            error={bills.error}
            title="Bills could not be loaded"
            onRetry={() => void bills.refetch()}
          />
        ) : (
          <BillTable
            bills={bills.data?.items ?? []}
            loading={bills.isPending}
            locale={display.locale}
            timeZone={display.timeZone}
            selectedId={selectedBillId}
            onSelect={setSelectedBillId}
          />
        )}
        {selectedBill && (
          <BillDetail
            bill={selectedBill}
            onChanged={refreshAll}
            onClose={() => setSelectedBillId(null)}
          />
        )}
      </section>

      <section aria-labelledby="ledger-heading" className="web-section">
        <h2 id="ledger-heading">Ledger</h2>
        {ledger.error ? (
          <ErrorNotice
            error={ledger.error}
            title="The ledger could not be loaded"
            onRetry={() => void ledger.refetch()}
          />
        ) : !session.check('ledger:read').allowed ? (
          <p className="web-denied-reason">{session.check('ledger:read').reason}</p>
        ) : (
          <>
            <p>
              Debits{' '}
              {formatMoney(
                {
                  amountMinor: ledger.data?.totals.debitsMinor ?? 0,
                  currency: ledger.data?.totals.currency ?? 'USD',
                },
                display.locale,
              )}{' '}
              · credits{' '}
              {formatMoney(
                {
                  amountMinor: ledger.data?.totals.creditsMinor ?? 0,
                  currency: ledger.data?.totals.currency ?? 'USD',
                },
                display.locale,
              )}{' '}
              ·{' '}
              {ledger.data?.totals.balanced
                ? 'balanced'
                : 'not balanced — review before closing the period'}
            </p>
            <ul className="web-list" aria-label="Recent ledger entries">
              {(ledger.data?.entries ?? []).slice(0, 10).map((entry) => (
                <li key={entry.id}>
                  <span>
                    {entry.direction === 'debit' ? 'Debit' : 'Credit'}{' '}
                    {entry.account.replaceAll('_', ' ')} ·{' '}
                    {formatMoney(entry.amount, display.locale)} · {entry.memo ?? 'No memo'} ·{' '}
                    {formatDate(entry.postedAt, display.locale, display.timeZone)}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

/**
 * Says which mailbox an invoice goes out from: the chosen address, else the default one.
 * `via` is a mailbox id, a bare provider ("my default there") or null ("my default").
 */
export function mailboxDescription(
  via: string | null,
  mailboxes: MailboxList | null,
): string | null {
  const items = mailboxes?.items ?? [];
  const pick = via?.includes(':')
    ? items.find((m) => m.id === via.toLowerCase())
    : via
      ? (items.find((m) => m.provider === via && m.isDefault) ??
        items.find((m) => m.provider === via))
      : items.find((m) => m.isDefault);
  if (pick) return `${MAILBOX_PROVIDER_LABEL[pick.provider]} ${pick.email}`;
  if (via?.includes(':')) return via.slice(via.indexOf(':') + 1);
  return via === 'gmail' || via === 'outlook' ? `your ${MAILBOX_PROVIDER_LABEL[via]}` : null;
}

function IssueInvoiceForm({
  partners,
  projects,
  mailboxes,
  onIssued,
}: {
  partners: readonly Connection[];
  projects: readonly NetworkProject[];
  mailboxes: MailboxList | null;
  onIssued: () => void;
}) {
  const { endpoints } = useApi();
  const session = useSession();
  const toast = useToast();
  const issueCheck = session.check('invoice:issue');
  const connected = mailboxes?.items ?? [];
  const [recipientEmail, setRecipientEmail] = useState('');
  /** A mailbox id (`gmail:you@x.com`), or '' for the default mailbox. */
  const [sendVia, setSendVia] = useState('');
  const orgId = session.orgId ?? '';
  const [autoSend, setAutoSendState] = useState(() =>
    issueCheck.allowed ? loadAutoSend(orgId, true) : false,
  );
  const setAutoSend = (on: boolean) => {
    setAutoSendState(on);
    saveAutoSend(orgId, on);
  };
  const [partnerOrgId, setPartnerOrgIdState] = useState('');
  /** Picking a company fills in the address last used for it, unless one was typed already. */
  const setPartnerOrgId = (next: string) => {
    setPartnerOrgIdState(next);
    const previous = partnerOrgId ? recipientEmailFor(orgId, partnerOrgId) : '';
    if (!recipientEmail.trim() || recipientEmail.trim() === previous) {
      setRecipientEmail(next ? recipientEmailFor(orgId, next) : '');
    }
  };
  const [projectId, setProjectId] = useState('');
  const [description, setDescription] = useState('Roof replacement — final invoice');
  const [quantity, setQuantity] = useState('1');
  const [price, setPrice] = useState('1250.00');
  const [taxPercent, setTaxPercent] = useState('0');
  const [dueOn, setDueOn] = useState(todayPlusDays(30));
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [key, setKey] = useState(newIdempotencyKey);

  const create = useMutation({
    mutationFn: () =>
      endpoints.createInvoice(
        {
          recipientOrgId: partnerOrgId,
          ...(projectId ? { projectId } : {}),
          dueOn,
          taxRate: (Number(taxPercent) / 100).toString(),
          lines: [
            {
              description,
              quantity,
              unit: 'each',
              unitPriceMinor: parseMoneyInput(price) ?? 0,
            },
          ],
          ...(recipientEmail.trim() ? { recipientEmail: recipientEmail.trim() } : {}),
          ...(sendVia ? { sendVia } : {}),
          autoSend,
        },
        key,
      ),
    onSuccess: (invoice) => {
      const via = mailboxDescription(invoice.email?.via ?? null, mailboxes);
      toast.show({
        tone: autoSend && invoice.deliveryStatus === 'draft' ? 'warning' : 'success',
        message: !autoSend
          ? `Draft ${invoice.number} created. Send it when it is ready.`
          : invoice.deliveryStatus === 'draft'
            ? `Draft ${invoice.number} was saved but could not be sent automatically. Press "Send invoice" to see why.`
            : invoice.email
              ? `${invoice.number} sent to ${invoice.recipientName ?? 'the company'} and is being emailed to ${invoice.email.recipient}${via ? ` from ${via}` : ''}.`
              : `${invoice.number} sent to ${invoice.recipientName ?? 'the company'}.`,
      });
      if (invoice.email) rememberRecipientEmail(orgId, partnerOrgId, invoice.email.recipient);
      setKey(newIdempotencyKey());
      setRecipientEmail('');
      onIssued();
    },
    onError: (error) => toast.show({ tone: 'danger', message: errorHint(error) }),
  });

  if (partners.length === 0) return null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!partnerOrgId) return setFieldError('Choose the company this invoice is for.');
    if (!description.trim()) return setFieldError('Describe what is being billed.');
    if (parseMoneyInput(price) === null) return setFieldError('Enter an amount like 1250.00.');
    if (!/^\d+(\.\d+)?$/.test(quantity) || Number(quantity) <= 0)
      return setFieldError('Enter a quantity above zero.');
    const tax = Number(taxPercent);
    if (!Number.isFinite(tax) || tax < 0 || tax >= 100)
      return setFieldError('Tax must be between 0 and 99.99%.');
    if (recipientEmail.trim()) {
      if (!MailAddressSchema.safeParse(recipientEmail).success)
        return setFieldError('Enter one valid email address, like accounts@company.com.');
      if (autoSend && connected.length === 0)
        return setFieldError(
          'Connect Gmail or Outlook in Settings → Email first, or clear the email address to send it inside Field Pro only.',
        );
    }
    setFieldError(null);
    create.mutate();
  };

  const projectOptions = projects
    .filter((p) => p.partnerOrgId === partnerOrgId)
    .map((p) => ({ value: p.id, label: `${p.reference} · ${p.name}` }));

  return (
    <form className="web-card" onSubmit={submit} noValidate aria-labelledby="issue-invoice-heading">
      <h3 id="issue-invoice-heading">Issue an invoice</h3>
      <Field
        label="Bill to"
        required
        hint="Only companies with an active invoice connection appear here."
      >
        <Select
          value={partnerOrgId}
          placeholder="Choose a company"
          options={partners.map((c) => ({ value: c.partnerOrgId, label: c.partnerDisplayName }))}
          onChange={(e) => {
            setPartnerOrgId(e.target.value);
            setProjectId('');
          }}
        />
      </Field>
      {projectOptions.length > 0 && (
        <Field
          label="Shared project"
          hint="Optional: links the invoice to a project both companies can see."
        >
          <Select
            value={projectId}
            placeholder="No project"
            options={projectOptions}
            onChange={(e) => setProjectId(e.target.value)}
          />
        </Field>
      )}
      <Field label="Description" required>
        <TextInput
          value={description}
          maxLength={500}
          onChange={(e) => setDescription(e.target.value)}
        />
      </Field>
      <Field label="Quantity" required>
        <TextInput
          inputMode="decimal"
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
      </Field>
      <Field label="Unit price" required hint="In dollars, e.g. 1250.00">
        <TextInput inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
      </Field>
      <Field label="Tax %" hint="Applied once to the subtotal.">
        <TextInput
          inputMode="decimal"
          value={taxPercent}
          onChange={(e) => setTaxPercent(e.target.value)}
        />
      </Field>
      <Field label="Due date" required>
        <TextInput type="date" value={dueOn} onChange={(e) => setDueOn(e.target.value)} />
      </Field>
      <Field
        label="Email to"
        hint="Optional. The invoice PDF is emailed here from your own Gmail or Outlook when it is sent."
      >
        <TextInput
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          placeholder="accounts@company.com"
          value={recipientEmail}
          onChange={(e) => setRecipientEmail(e.target.value)}
        />
      </Field>
      {recipientEmail.trim() !== '' &&
        (connected.length > 0 ? (
          <Field label="Send from" hint="Change the default in Settings → Email.">
            <Select
              value={sendVia}
              onChange={(e) => setSendVia(e.target.value)}
              options={[
                {
                  value: '',
                  label: `Default (${connected.find((m) => m.isDefault)?.email ?? connected[0]!.email})`,
                },
                ...connected.map((m) => ({
                  value: m.id,
                  label: `${MAILBOX_PROVIDER_LABEL[m.provider]} · ${m.email}`,
                })),
              ]}
            />
          </Field>
        ) : (
          <p className="web-muted web-small" role="status">
            No mailbox connected. <Link href="/settings/email">Connect Gmail or Outlook</Link> to
            email invoices automatically.
          </p>
        ))}
      <Checkbox
        label="Send automatically when created"
        hint={
          issueCheck.allowed
            ? 'Issues it to the company and emails it the moment you create it (if an address is entered). No review step. Untick to keep a draft. This device remembers your choice.'
            : issueCheck.reason
        }
        checked={autoSend}
        disabled={!issueCheck.allowed}
        onChange={(e) => setAutoSend(e.target.checked)}
      />
      {fieldError && (
        <p className="web-field-error" role="alert">
          {fieldError}
        </p>
      )}
      {create.error && <ErrorNotice error={create.error} title="The invoice was not created" />}
      <Button type="submit" loading={create.isPending}>
        {autoSend
          ? recipientEmail.trim()
            ? 'Create, send and email invoice'
            : 'Create and send invoice'
          : 'Create draft invoice'}
      </Button>
    </form>
  );
}

const EMAIL_STATUS_PILL = {
  queued: { label: 'Queued', tone: 'info' },
  sent: { label: 'Emailed', tone: 'success' },
  failed: { label: 'Not sent', tone: 'danger' },
  unknown: { label: 'Check Sent folder', tone: 'warning' },
} as const;

/** Where the invoice email stands, with the reason when it did not go out. */
function InvoiceEmailCell({ invoice }: { invoice: IssuedInvoice }) {
  const email = invoice.email;
  if (!email) return <span className="web-muted web-small">—</span>;
  const pill = email.status ? EMAIL_STATUS_PILL[email.status] : null;
  return (
    <span className="web-small" style={{ display: 'grid', gap: 2 }}>
      <span style={{ overflowWrap: 'anywhere' }}>{email.recipient}</span>
      {pill ? (
        <StatusPill status={email.status!} label={pill.label} tone={pill.tone} size="sm" />
      ) : (
        <span className="web-muted">Emails when sent</span>
      )}
      {email.from && email.status === 'sent' && (
        <span className="web-muted">from {email.from}</span>
      )}
      {email.error && <span className="web-error">{email.error}</span>}
    </span>
  );
}

/**
 * What the customer actually did with the tracked view link. Nulls mean "not recorded" —
 * an open is only claimed when the link was really visited.
 */
function InvoiceEngagementCell({ invoice }: { invoice: IssuedInvoice }) {
  const display = useDisplay();
  const engagement = invoice.engagement;
  if (!engagement) return <span className="web-muted web-small">No view link yet</span>;
  if (engagement.linkRevoked) return <span className="web-muted web-small">View link revoked</span>;
  return (
    <span className="web-small" style={{ display: 'grid', gap: 2 }}>
      {engagement.firstOpenedAt ? (
        <span>
          Opened {formatDateTime(engagement.firstOpenedAt, display.locale, display.timeZone)}
          {engagement.openCount > 1 ? ` (${engagement.openCount} views)` : ''}
        </span>
      ) : (
        <span className="web-muted">Not opened yet</span>
      )}
      {engagement.signedAt ? (
        <span>
          Signed {formatDateTime(engagement.signedAt, display.locale, display.timeZone)}
          {engagement.signerName ? ` by ${engagement.signerName}` : ''}
        </span>
      ) : null}
    </span>
  );
}

function SentInvoiceTable({
  invoices,
  loading,
  onChanged,
}: {
  invoices: readonly IssuedInvoice[];
  loading: boolean;
  onChanged: () => void;
}) {
  const { endpoints } = useApi();
  const session = useSession();
  const display = useDisplay();
  const toast = useToast();
  const [sendingId, setSendingId] = useState<string | null>(null);
  const issueCheck = session.check('invoice:issue');

  const send = useMutation({
    mutationFn: (invoice: IssuedInvoice) => endpoints.sendInvoice(invoice.id),
    onSuccess: (invoice) => {
      toast.show({
        tone: 'success',
        message: invoice.email
          ? `${invoice.number} delivered to ${invoice.recipientName ?? 'the company'} and is being emailed to ${invoice.email.recipient}.`
          : `${invoice.number} delivered to ${invoice.recipientName ?? 'the company'}.`,
      });
      setSendingId(null);
      onChanged();
    },
    onError: (error) => toast.show({ tone: 'danger', message: errorHint(error) }),
  });
  const reEmail = useMutation({
    mutationFn: (invoice: IssuedInvoice) => endpoints.emailInvoice(invoice.id),
    onSuccess: (invoice) => {
      toast.show({
        tone: 'success',
        message: `${invoice.number} is being emailed to ${invoice.email?.recipient ?? 'the recipient'} again.`,
      });
      setSendingId(null);
      onChanged();
    },
    onError: (error) => toast.show({ tone: 'danger', message: errorHint(error) }),
  });
  const viewLink = useMutation({
    mutationFn: (invoice: IssuedInvoice) => endpoints.invoiceViewLink(invoice.id),
    onSuccess: async (link, invoice) => {
      try {
        await navigator.clipboard.writeText(link.url);
        toast.show({
          tone: 'success',
          message: `Customer view link for ${invoice.number} copied. Opening it records when the customer views the invoice.`,
        });
      } catch {
        toast.show({
          tone: 'success',
          message: `Customer view link for ${invoice.number}: ${link.url}`,
        });
      }
      onChanged();
    },
    onError: (error) => toast.show({ tone: 'danger', message: errorHint(error) }),
  });

  const columns: DataTableColumn<IssuedInvoice>[] = [
    {
      id: 'number',
      header: 'Number',
      primary: true,
      sortValue: (i) => i.number,
      cell: (i) => <Link href={`/invoice-dashboard?invoice=${i.id}`}>{i.number}</Link>,
    },
    {
      id: 'to',
      header: 'Bill to',
      sortValue: (i) => i.recipientName ?? '',
      cell: (i) => i.recipientName ?? '—',
    },
    {
      id: 'total',
      header: 'Total',
      sortValue: (i) => i.totalMinor,
      cell: (i) => formatMoney({ amountMinor: i.totalMinor, currency: i.currency }, display.locale),
    },
    {
      id: 'status',
      header: 'Status',
      sortValue: (i) => i.deliveryStatus,
      cell: (i) => <StatusPill status={i.deliveryStatus} size="sm" />,
    },
    {
      id: 'email',
      header: 'Email',
      sortValue: (i) => i.email?.status ?? '',
      cell: (i) => <InvoiceEmailCell invoice={i} />,
    },
    {
      id: 'engagement',
      header: 'Customer viewed',
      sortValue: (i) => i.engagement?.firstOpenedAt ?? '',
      cell: (i) => <InvoiceEngagementCell invoice={i} />,
    },
    {
      id: 'due',
      header: 'Due',
      sortValue: (i) => i.dueOn ?? '',
      cell: (i) => (i.dueOn ? formatDate(i.dueOn, display.locale, display.timeZone) : '—'),
    },
    {
      id: 'actions',
      header: 'Actions',
      cell: (i) =>
        i.deliveryStatus === 'draft' ? (
          <GuardedButton
            size="sm"
            deniedReason={issueCheck.allowed ? undefined : issueCheck.reason}
            loading={send.isPending && sendingId === i.id}
            onClick={() => {
              setSendingId(i.id);
              send.mutate(i);
            }}
          >
            Send invoice
          </GuardedButton>
        ) : i.email && (i.email.status === 'failed' || i.email.status === 'unknown') ? (
          <GuardedButton
            size="sm"
            variant="secondary"
            deniedReason={issueCheck.allowed ? undefined : issueCheck.reason}
            loading={reEmail.isPending && sendingId === i.id}
            onClick={() => {
              setSendingId(i.id);
              reEmail.mutate(i);
            }}
          >
            {i.email.status === 'unknown' ? 'Email again (check Sent first)' : 'Email again'}
          </GuardedButton>
        ) : (
          <span style={{ display: 'grid', gap: 4, justifyItems: 'start' }}>
            <span className="web-muted web-small">Delivered</span>
            <GuardedButton
              size="sm"
              variant="secondary"
              deniedReason={issueCheck.allowed ? undefined : issueCheck.reason}
              loading={viewLink.isPending && sendingId === i.id}
              onClick={() => {
                setSendingId(i.id);
                viewLink.mutate(i);
              }}
            >
              Copy customer view link
            </GuardedButton>
          </span>
        ),
    },
  ];

  return (
    <DataTable
      caption="Invoices you sent"
      captionHidden
      columns={columns}
      rows={invoices}
      rowKey={(i) => i.id}
      state={loading ? { status: 'loading', label: 'Loading invoices' } : undefined}
      emptyTitle="No invoices yet. Create a draft above, then send it to the connected company."
    />
  );
}

function BillTable({
  bills,
  loading,
  locale,
  timeZone,
  selectedId,
  onSelect,
}: {
  bills: readonly Bill[];
  loading: boolean;
  locale: string;
  timeZone?: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
}) {
  const columns: DataTableColumn<Bill>[] = [
    {
      id: 'number',
      header: 'Number',
      primary: true,
      sortValue: (b) => b.number,
      cell: (b) => b.number,
    },
    { id: 'from', header: 'From', sortValue: (b) => b.issuerName, cell: (b) => b.issuerName },
    {
      id: 'total',
      header: 'Total',
      sortValue: (b) => b.totalMinor,
      cell: (b) => formatMoney({ amountMinor: b.totalMinor, currency: b.currency }, locale),
    },
    {
      id: 'status',
      header: 'Status',
      sortValue: (b) => b.status,
      cell: (b) => <StatusPill status={b.status} size="sm" />,
    },
    {
      id: 'due',
      header: 'Due',
      sortValue: (b) => b.dueOn ?? '',
      cell: (b) => (b.dueOn ? formatDate(b.dueOn, locale, timeZone) : '—'),
    },
    {
      id: 'actions',
      header: 'Actions',
      cell: (b) => (
        <Button
          size="sm"
          variant={b.id === selectedId ? 'secondary' : 'ghost'}
          onClick={() => onSelect(b.id)}
        >
          {b.id === selectedId ? 'Reviewing' : 'Review'}
        </Button>
      ),
    },
  ];
  return (
    <DataTable
      caption="Bills you received"
      captionHidden
      columns={columns}
      rows={bills}
      rowKey={(b) => b.id}
      state={loading ? { status: 'loading', label: 'Loading bills' } : undefined}
      emptyTitle="No bills received. A connected company's invoice appears here for approval or dispute."
    />
  );
}

function BillDetail({
  bill,
  onChanged,
  onClose,
}: {
  bill: Bill;
  onChanged: () => void;
  onClose: () => void;
}) {
  const { endpoints } = useApi();
  const session = useSession();
  const display = useDisplay();
  const toast = useToast();
  const [reason, setReason] = useState('');
  const [method, setMethod] = useState<'bank_transfer' | 'check' | 'cash' | 'card_stand_in'>(
    'bank_transfer',
  );
  const [key] = useState(newIdempotencyKey);
  const approveCheck = session.check('bill:approve');
  const disputeCheck = session.check('bill:dispute');
  const payCheck = session.check('bill:pay');

  const run = (message: string) => {
    toast.show({ tone: 'success', message });
    onChanged();
  };
  const fail = (error: unknown) => toast.show({ tone: 'danger', message: errorHint(error) });

  const approve = useMutation({
    mutationFn: () => endpoints.approveBill(bill.id),
    onSuccess: () => run(`${bill.number} approved. ${bill.issuerName} has been notified.`),
    onError: fail,
  });
  const dispute = useMutation({
    mutationFn: () => endpoints.disputeBill(bill.id, reason),
    onSuccess: () => run(`${bill.number} disputed. ${bill.issuerName} sees your reason.`),
    onError: fail,
  });
  const settle = useMutation({
    mutationFn: () => endpoints.settleBill(bill.id, method, undefined, key),
    onSuccess: () => run(`Payment of ${bill.number} recorded and the ledger updated.`),
    onError: fail,
  });

  return (
    <div className="web-card" role="region" aria-label={`Bill ${bill.number} detail`}>
      <h3>
        {bill.number} · {bill.issuerName}
      </h3>
      <p className="web-muted">
        Issued {bill.issuedOn ? formatDate(bill.issuedOn, display.locale, display.timeZone) : '—'}
        {bill.dueOn ? ` · due ${formatDate(bill.dueOn, display.locale, display.timeZone)}` : ''}
        {bill.projectName ? ` · ${bill.projectName}` : ''} ·{' '}
        <StatusPill status={bill.status} size="sm" />
      </p>
      <ul className="web-list" aria-label="Bill lines">
        {bill.lines.map((line, index) => (
          <li key={`${line.description}-${index}`}>
            <span>
              {line.description} · {line.quantity} ×{' '}
              {formatMoney(
                { amountMinor: line.unitPriceMinor, currency: bill.currency },
                display.locale,
              )}{' '}
              ={' '}
              {formatMoney(
                { amountMinor: line.amountMinor, currency: bill.currency },
                display.locale,
              )}
            </span>
          </li>
        ))}
      </ul>
      <p>
        Subtotal{' '}
        {formatMoney({ amountMinor: bill.subtotalMinor, currency: bill.currency }, display.locale)}{' '}
        · tax {formatMoney({ amountMinor: bill.taxMinor, currency: bill.currency }, display.locale)}{' '}
        ·{' '}
        <strong>
          {formatMoney({ amountMinor: bill.totalMinor, currency: bill.currency }, display.locale)}
        </strong>
      </p>
      {bill.disputeReason && <p className="web-denied-reason">Disputed: {bill.disputeReason}</p>}

      <div className="web-inline-form">
        <GuardedButton
          deniedReason={
            bill.status === 'received'
              ? approveCheck.allowed
                ? undefined
                : approveCheck.reason
              : `A ${bill.status} bill cannot be approved.`
          }
          loading={approve.isPending}
          onClick={() => approve.mutate()}
        >
          Approve bill
        </GuardedButton>
        <Button variant="secondary" onClick={onClose}>
          Close
        </Button>
      </div>

      <Field label="Dispute reason" hint="At least 10 characters. The issuer sees this text.">
        <TextInput value={reason} maxLength={2000} onChange={(e) => setReason(e.target.value)} />
      </Field>
      <GuardedButton
        variant="danger"
        disabled={reason.trim().length < 10}
        deniedReason={
          bill.status === 'received' || bill.status === 'approved'
            ? disputeCheck.allowed
              ? undefined
              : disputeCheck.reason
            : `A ${bill.status} bill cannot be disputed.`
        }
        loading={dispute.isPending}
        onClick={() => dispute.mutate()}
      >
        Dispute bill
      </GuardedButton>

      <Field
        label="Record payment"
        hint="No card processor is connected. This records a manual or stand-in settlement and posts the ledger."
      >
        <Select
          value={method}
          options={[
            { value: 'bank_transfer', label: 'Bank transfer' },
            { value: 'check', label: 'Check' },
            { value: 'cash', label: 'Cash' },
            { value: 'card_stand_in', label: 'Card (stand-in, no processor)' },
          ]}
          onChange={(e) => setMethod(e.target.value as typeof method)}
        />
      </Field>
      <GuardedButton
        deniedReason={
          bill.status === 'approved'
            ? payCheck.allowed
              ? undefined
              : payCheck.reason
            : 'Approve the bill before recording a payment.'
        }
        loading={settle.isPending}
        onClick={() => settle.mutate()}
      >
        Record payment
      </GuardedButton>

      {bill.status === 'paid' && (
        <EmptyState
          title="Settled"
          description="The issuer's invoice and ledger were updated in the same transaction."
        />
      )}
    </div>
  );
}
