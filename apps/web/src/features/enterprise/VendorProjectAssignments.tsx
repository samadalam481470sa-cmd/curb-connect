'use client';

import {
  AssignVendorProject,
  SetVendorAssignmentPolicy,
  VendorAssignmentPolicy,
  VendorAssignmentWorkspace,
  VendorProjectAssignment,
} from '@fieldline/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint, isApiError } from '../../lib/api';
import { useApi, useSession } from '../../lib/session';

type Workspace = z.infer<typeof VendorAssignmentWorkspace>;
const scopes = {
  project_summary: 'Project summary',
  trade_scope: 'Project summary and approved trade scope',
};

function issue(cause: unknown) {
  return cause instanceof z.ZodError
    ? (cause.issues[0]?.message ?? 'Check the form.')
    : errorHint(cause);
}

export function VendorProjectAssignments({ projectId }: { projectId: string }) {
  const { api } = useApi();
  const session = useSession();
  const [open, setOpen] = useState(false);
  const path = '/v1/enterprise/projects/' + projectId + '/vendor-assignments';
  const data = useQuery({
    queryKey: ['enterprise', session.orgId, projectId, 'vendor-assignments'],
    queryFn: () => api.get(path, { schema: VendorAssignmentWorkspace }),
    enabled: open,
  });
  return (
    <details
      className="enterprise-panel enterprise-stack"
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>Project vendor assignments</summary>
      {open && data.isPending && <p role="status">Loading project vendor assignments…</p>}
      {data.isError && (
        <>
          <p role="alert">{errorHint(data.error)}</p>
          <button type="button" onClick={() => void data.refetch()}>
            Reload assignments
          </button>
        </>
      )}
      {data.data && (
        <>
          {data.data.policy ? (
            <p>
              {data.data.policy.marketRegion} · {data.data.assigned.length} of{' '}
              {data.data.policy.capacity} vendor slots ·{' '}
              {data.data.policy.acceptingAssignments
                ? 'Accepting assignments'
                : 'Assignments paused'}
            </p>
          ) : (
            <p>Set the project’s service region and vendor capacity to begin assignments.</p>
          )}
          {session.can('org:settings_update') && (
            <AssignmentPolicyForm
              key={data.data.policy?.revision ?? 0}
              path={path}
              workspace={data.data}
              onSaved={() => data.refetch()}
            />
          )}
          <ProjectAssignmentForm
            path={path}
            projectId={projectId}
            workspace={data.data}
            onSaved={() => data.refetch()}
          />
          {data.data.assigned.length > 0 && (
            <ul aria-label="Approved vendor assignments">
              {data.data.assigned.map((row) => (
                <li key={row.id}>
                  {row.vendorLegalName} · {row.tradeName} · {scopes[row.scopeGrant]}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </details>
  );
}

function AssignmentPolicyForm({
  path,
  workspace,
  onSaved,
}: {
  path: string;
  workspace: Workspace;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const policy = workspace.policy;
  const [edit, setEdit] = useState(false);
  const [error, setError] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const save = useMutation({
    mutationFn: (input: z.infer<typeof SetVendorAssignmentPolicy>) =>
      api.put(path + '/policy', input, {
        ifMatch: policy?.revision ?? 0,
        schema: VendorAssignmentPolicy,
      }),
    onSuccess: async () => {
      setEdit(false);
      await onSaved();
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending) return;
    const form = new FormData(event.currentTarget);
    const draft = {
      marketRegion: form.get('marketRegion'),
      acceptingAssignments: form.get('active') === 'on',
      capacity: Number(form.get('capacity')),
      managerMembershipId: form.get('manager') || null,
      reason: form.get('reason'),
    };
    const key = JSON.stringify(draft);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    try {
      await save.mutateAsync(
        SetVendorAssignmentPolicy.parse({ ...draft, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(issue(cause));
    }
  }
  if (!edit)
    return (
      <button type="button" onClick={() => setEdit(true)}>
        Set project assignment policy
      </button>
    );
  return (
    <form aria-label="Project assignment policy" className="enterprise-stack" onSubmit={submit}>
      <label>
        Project service region
        <select name="marketRegion" defaultValue={policy?.marketRegion ?? ''} required>
          <option value="">Choose the project’s region</option>
          {workspace.regions.map(({ code, name }) => (
            <option key={code} value={code}>
              {name} ({code})
            </option>
          ))}
        </select>
      </label>
      <label>
        Vendor capacity
        <input
          name="capacity"
          type="number"
          min={1}
          max={200}
          defaultValue={policy?.capacity}
          required
        />
      </label>
      <label>
        Project manager
        <select name="manager" defaultValue={policy?.managerMembershipId ?? ''}>
          <option value="">Company administrators</option>
          {workspace.managers.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <input
          name="active"
          type="checkbox"
          defaultChecked={policy?.acceptingAssignments ?? true}
        />{' '}
        Accept new vendor assignments
      </label>
      <label>
        Policy reason
        <input name="reason" minLength={5} maxLength={500} required />
      </label>
      {error && <p role="alert">{error}</p>}
      {isApiError(save.error) && save.error.status === 412 && (
        <button type="button" onClick={() => void onSaved()}>
          Load current policy
        </button>
      )}
      <button type="submit" disabled={save.isPending}>
        Save project assignment policy
      </button>
      <button
        type="button"
        disabled={save.isPending}
        onClick={() => {
          setEdit(false);
          setError('');
        }}
      >
        Cancel policy changes
      </button>
    </form>
  );
}

function ProjectAssignmentForm({
  path,
  projectId,
  workspace,
  onSaved,
}: {
  path: string;
  projectId: string;
  workspace: Workspace;
  onSaved: () => Promise<unknown>;
}) {
  const { api } = useApi();
  const [editing, setEditing] = useState(false);
  const [vendorId, setVendorId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const attempt = useRef<{ key: string; id: string } | null>(null);
  const selected = workspace.applicants.find(({ id }) => id === vendorId);
  const save = useMutation({
    mutationFn: (input: z.infer<typeof AssignVendorProject>) =>
      api.post(path, input, { schema: VendorProjectAssignment }),
    onSuccess: async (row) => {
      setNotice('Assignment recorded for ' + row.tradeName + '.');
      setEditing(false);
      await onSaved();
    },
  });
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (save.isPending || !selected || !workspace.policy) return;
    const form = new FormData(event.currentTarget);
    const draft = {
      vendorId,
      projectId,
      tradeId: form.get('tradeId'),
      scopeGrant: form.get('scopeGrant'),
      policyRevision: workspace.policy.revision,
      qualificationDecisionId: selected.qualificationDecisionId,
      assignmentReason: form.get('reason'),
    };
    const key = JSON.stringify(draft);
    if (attempt.current?.key !== key) attempt.current = { key, id: crypto.randomUUID() };
    setError('');
    try {
      await save.mutateAsync(
        AssignVendorProject.parse({ ...draft, clientRequestId: attempt.current.id }),
      );
    } catch (cause) {
      setError(issue(cause));
    }
  }
  return (
    <>
      {notice && <p role="status">{notice}</p>}
      {workspace.canAssign && workspace.applicants.length === 0 && (
        <p>No current vendor qualification matches the project region.</p>
      )}
      {!editing && workspace.canAssign && workspace.applicants.length > 0 && (
        <button
          type="button"
          onClick={() => {
            setNotice('');
            setEditing(true);
          }}
        >
          Assign vendor to project
        </button>
      )}
      {editing && (
        <form aria-label="Project vendor assignment" className="enterprise-stack" onSubmit={submit}>
          <label>
            Qualified vendor
            <select value={vendorId} onChange={(event) => setVendorId(event.target.value)} required>
              <option value="">Choose a vendor</option>
              {workspace.applicants.map(({ id, legalName }) => (
                <option key={id} value={id}>
                  {legalName}
                </option>
              ))}
            </select>
          </label>
          {selected && (
            <label>
              Assigned trade
              <select key={vendorId} name="tradeId" required>
                <option value="">Choose a trade</option>
                {selected.trades.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            Vendor access
            <select name="scopeGrant">
              {Object.entries(scopes).map(([value, text]) => (
                <option key={value} value={value}>
                  {text}
                </option>
              ))}
            </select>
          </label>
          <label>
            Assignment reason
            <input name="reason" minLength={5} maxLength={500} required />
          </label>
          {error && <p role="alert">{error}</p>}
          {isApiError(save.error) && [409, 412].includes(save.error.status) && (
            <button type="button" onClick={() => void onSaved()}>
              Load current assignment options
            </button>
          )}
          <button type="submit" disabled={!selected || !workspace.canAssign || save.isPending}>
            Save vendor assignment
          </button>
          <button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              setEditing(false);
              setError('');
            }}
          >
            Cancel assignment
          </button>
        </form>
      )}
    </>
  );
}
