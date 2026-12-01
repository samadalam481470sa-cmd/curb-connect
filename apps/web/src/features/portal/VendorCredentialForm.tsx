'use client';

import {
  StageVendorCredentialUpload,
  SubmitVendorCredential,
  VENDOR_COMPLIANCE_MAX_BYTES,
  VendorCredentialList,
  VendorCredentialReceipt,
  VendorCredentialType,
  VendorCredentialUpload,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { createApiClient, errorHint, isApiError } from '../../lib/api';
import { fileAsBase64 } from '../../lib/uploadEncoding';

const api = createApiClient();
const labels: Record<z.infer<typeof VendorCredentialType>, string> = {
  insurance: 'Insurance certificate',
  license: 'License',
  w9: 'W-9',
  safety: 'Safety credential',
};

export function VendorCredentialForm({
  invitationId,
  token,
}: {
  invitationId: string;
  token: string;
}) {
  const endpoint = '/v1/portal/vendor/onboarding/' + invitationId + '/credentials';
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [documentType, setType] = useState<z.infer<typeof VendorCredentialType>>('insurance');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [pendingFile, setPendingFile] = useState(false);
  const attempt = useRef<{
    key: string;
    id: string;
    file?: z.infer<typeof VendorCredentialUpload>;
  } | null>(null);
  const submission = useRef<{ key: string; id: string } | null>(null);
  const history = useQuery({
    queryKey: ['portal', 'vendor-compliance', invitationId, token],
    queryFn: () => api.post(endpoint + '/history', { token }, { schema: VendorCredentialList }),
    enabled: open,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const submitCredential = useMutation({
    mutationFn: ({
      command,
      revision,
    }: {
      command: z.infer<typeof SubmitVendorCredential>;
      revision: number;
    }) => api.post(endpoint, command, { schema: VendorCredentialReceipt, ifMatch: revision }),
    onSuccess: async (receipt) => {
      setNotice(labels[receipt.documentType] + ' was submitted for review.');
      setEditing(false);
      attempt.current = null;
      submission.current = null;
      await history.refetch();
    },
  });
  const latest = history.data?.items.find((item) => item.documentType === documentType);
  const busy = pendingFile || submitCredential.isPending;
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !history.data) return;
    const data = new FormData(event.currentTarget);
    const file = data.get('file');
    const expiresOn = data.get('expiresOn') || null;
    setError('');
    if (!(file instanceof File) || !file.size || file.size > VENDOR_COMPLIANCE_MAX_BYTES) {
      setError('Choose a credential document up to 4 MiB.');
      return;
    }
    setPendingFile(true);
    try {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      const uploadKey = file.name + ':' + Array.from(new Uint8Array(digest)).join(',');
      if (attempt.current?.key !== uploadKey)
        attempt.current = { key: uploadKey, id: crypto.randomUUID() };
      if (!attempt.current.file)
        attempt.current.file = await api.post(
          endpoint + '/uploads',
          StageVendorCredentialUpload.parse({
            filename: file.name,
            contentBase64: await fileAsBase64(file),
            token,
            clientRequestId: attempt.current.id,
          }),
          { schema: VendorCredentialUpload },
        );
      const uploadId = attempt.current.file.id;
      const revision = latest?.revision ?? 0;
      const key = JSON.stringify([uploadId, documentType, expiresOn, revision]);
      if (submission.current?.key !== key) submission.current = { key, id: crypto.randomUUID() };
      await submitCredential.mutateAsync({
        command: SubmitVendorCredential.parse({
          vendorId: invitationId,
          token,
          uploadId,
          documentType,
          expiresOn,
          clientRequestId: submission.current.id,
        }),
        revision,
      });
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the form.')
          : errorHint(cause),
      );
      if (isApiError(cause) && cause.status === 412) await history.refetch();
    } finally {
      setPendingFile(false);
    }
  }
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>Compliance documents</summary>
      {notice && <p role="status">{notice}</p>}
      {open && history.isPending && <p role="status">Loading credential history…</p>}
      {history.isError && (
        <>
          <p role="alert">{errorHint(history.error)}</p>
          <button type="button" onClick={() => void history.refetch()}>
            Retry credential history
          </button>
        </>
      )}
      {history.data?.items.length === 0 && <p>No credentials submitted.</p>}
      {Boolean(history.data?.items.length) && (
        <ul aria-label="Credential history">
          {history.data?.items.map((row) => (
            <li key={row.id}>
              {labels[row.documentType]} · Revision {row.revision} · Awaiting review ·{' '}
              {row.file.filename}
              {row.expiresOn && ' · Expires ' + row.expiresOn}
            </li>
          ))}
        </ul>
      )}
      {history.data && !editing && (
        <button
          type="button"
          onClick={() => {
            setEditing(true);
            setNotice('');
          }}
        >
          Upload compliance document
        </button>
      )}
      {editing && (
        <form className="enterprise-stack" onSubmit={submit}>
          <label>
            Credential type
            <select
              name="documentType"
              value={documentType}
              disabled={busy}
              onChange={(event) => setType(VendorCredentialType.parse(event.target.value))}
            >
              {VendorCredentialType.options.map((value) => (
                <option key={value} value={value}>
                  {labels[value]}
                </option>
              ))}
            </select>
          </label>
          {latest && <p>Current submission is revision {latest.revision}.</p>}
          <label>
            Credential expiration
            <input name="expiresOn" type="date" disabled={busy} required={documentType !== 'w9'} />
          </label>
          <label>
            Private credential file
            <input
              name="file"
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              required
              disabled={busy}
            />
          </label>
          {error && <p role="alert">{error}</p>}
          <button type="submit" disabled={busy}>
            {busy ? 'Verifying document…' : 'Submit credential for review'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setEditing(false);
              setError('');
              attempt.current = null;
              submission.current = null;
            }}
          >
            Cancel credential upload
          </button>
        </form>
      )}
    </details>
  );
}
