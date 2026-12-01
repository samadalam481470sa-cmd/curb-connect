'use client';

import {
  TAKEOFF_IMAGE_MAX_BYTES,
  TakeoffImageSource,
  TakeoffCadSource,
  UploadTakeoffImageSource,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';

const sourceSchema = z.union([TakeoffImageSource, TakeoffCadSource]);
const sourcesSchema = z.object({ items: z.array(sourceSchema) });
type Source = z.infer<typeof sourceSchema>;
type Upload = z.infer<typeof UploadTakeoffImageSource>;
const status: Record<Source['state'], string> = {
  queued: 'Waiting for scanning',
  processing: 'Scanning and converting to a plan PDF',
  ready: 'Ready to select as a plan PDF',
  rejected: 'The file was rejected',
  failed: 'Could not finish processing',
};
const failure: Record<NonNullable<Source['errorCode']>, string> = {
  scanner_unavailable: 'The scanner is unavailable. Retry when it is connected.',
  infected: 'The scan rejected the file. Choose a different plan file.',
  invalid_image: 'Choose a readable PNG or JPEG within the supported dimensions.',
  invalid_cad: 'Choose a readable CAD drawing with a complete model-space plan.',
  unsupported_cad:
    'Export supported model-space lines, lightweight polylines, circles or arcs as DXF.',
  cad_too_complex: 'Export a smaller CAD drawing with fewer objects.',
  storage_unavailable: 'The private file store is unavailable. Retry processing.',
  project_unavailable: 'Project access is unavailable. Retry when access is restored.',
};

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Could not read the selected plan file.'));
    reader.onabort = () => reject(new Error('The file read was interrupted.'));
    reader.readAsDataURL(file);
  });
}

export function TakeoffImageSources({
  path,
  sourcesKey,
  format = 'image',
}: {
  path: string;
  sourcesKey: readonly unknown[];
  format?: 'image' | 'cad';
}) {
  const { api } = useApi();
  const cache = useQueryClient();
  const cad = format === 'cad';
  const target = path + (cad ? '/cad-sources' : '/image-sources');
  const key = [...sourcesKey, cad ? 'cad' : 'images'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: sourcesSchema }),
    refetchInterval: (query) =>
      query.state.data?.items.some(({ state }) => state === 'queued' || state === 'processing')
        ? 2000
        : false,
  });
  const [reading, setReading] = useState(false);
  const [error, setError] = useState('');
  const seenReady = useRef('');
  const uploadAttempt = useRef<{ file: File; title: string; input: Upload } | null>(null);
  const retryAttempt = useRef<{ source: Source; id: string } | null>(null);
  const upload = useMutation({
    mutationFn: (input: Upload) => api.post(target, input, { schema: sourceSchema }),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const retry = useMutation({
    mutationFn: ({ source, id }: NonNullable<typeof retryAttempt.current>) =>
      api.post(
        target + '/' + source.id + '/retry',
        { clientRequestId: id },
        { ifMatch: source.revision, schema: sourceSchema },
      ),
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });
  const ready = (state.data?.items ?? [])
    .filter(({ state }) => state === 'ready')
    .map(({ id }) => id)
    .join(',');
  useEffect(() => {
    if (seenReady.current === ready) return;
    seenReady.current = ready;
    void cache.invalidateQueries({ queryKey: sourcesKey, exact: true });
  }, [cache, ready, sourcesKey]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reading || upload.isPending) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const file = fields.get('source');
    const title = String(fields.get('title') ?? '');
    if (!(file instanceof File) || !file.size || file.size > TAKEOFF_IMAGE_MAX_BYTES) {
      setError(
        cad ? 'Choose a DXF or DWG of 8 MiB or less.' : 'Choose a PNG or JPEG of 8 MiB or less.',
      );
      return;
    }
    setError('');
    setReading(true);
    try {
      if (uploadAttempt.current?.file !== file || uploadAttempt.current.title !== title) {
        const input = UploadTakeoffImageSource.parse({
          title,
          filename: file.name,
          contentBase64: await toBase64(file),
          clientRequestId: crypto.randomUUID(),
        });
        uploadAttempt.current = { file, title, input };
      }
      await upload.mutateAsync(uploadAttempt.current.input);
      uploadAttempt.current = null;
      form.reset();
    } catch (cause) {
      setError(
        cause instanceof z.ZodError
          ? (cause.issues[0]?.message ?? 'Check the selected plan file.')
          : errorHint(cause),
      );
    } finally {
      setReading(false);
    }
  }

  function retrySource(source: Source) {
    if (retry.isPending) return;
    if (
      retryAttempt.current?.source.id !== source.id ||
      retryAttempt.current.source.revision !== source.revision
    )
      retryAttempt.current = { source, id: crypto.randomUUID() };
    retry.mutate(retryAttempt.current);
  }

  return (
    <details className="enterprise-stack">
      <summary>{cad ? 'Add a CAD plan' : 'Add a plan image'}</summary>
      <form
        className="enterprise-form"
        aria-label={cad ? 'Upload a CAD plan' : 'Upload a plan image'}
        onSubmit={(event) => void submit(event)}
      >
        <label>
          {cad ? 'CAD plan title' : 'Image title'} <input name="title" maxLength={180} required />
        </label>
        <label>
          {cad ? 'DXF or DWG CAD plan' : 'PNG or JPEG plan image'}{' '}
          <input
            name="source"
            type="file"
            accept={
              cad
                ? '.dxf,.dwg,application/dxf,image/vnd.dwg'
                : 'image/png,image/jpeg,.png,.jpg,.jpeg'
            }
            required
          />
        </label>
        {error && (
          <p role="alert" className="enterprise-error">
            {error}
          </p>
        )}
        <button type="submit" disabled={reading || upload.isPending}>
          {reading
            ? 'Preparing upload…'
            : cad
              ? 'Queue CAD plan for scanning'
              : 'Queue image for scanning'}
        </button>
      </form>
      {state.isPending && (
        <p role="status">{cad ? 'Loading CAD plans…' : 'Loading plan images…'}</p>
      )}
      {state.isError && (
        <div>
          <p role="alert">{errorHint(state.error)}</p>
          <button type="button" onClick={() => void state.refetch()}>
            {cad ? 'Retry loading CAD plans' : 'Retry loading plan images'}
          </button>
        </div>
      )}
      {retry.error && (
        <p role="alert" className="enterprise-error">
          {errorHint(retry.error)}
        </p>
      )}
      {(state.data?.items.length ?? 0) > 0 && (
        <ul
          aria-label={cad ? 'CAD plan processing' : 'Plan image processing'}
          className="enterprise-stack"
        >
          {state.data?.items.map((source) => (
            <li key={source.id}>
              <p>
                <strong>{source.title}</strong> · {status[source.state]}
              </p>
              {'widthPixels' in source && source.widthPixels && source.heightPixels && (
                <p>
                  {source.widthPixels} × {source.heightPixels} pixels
                </p>
              )}
              {'cadWidthPoints' in source && source.cadWidthPoints && source.cadHeightPoints && (
                <p>
                  {source.cadWidthPoints} × {source.cadHeightPoints} pt ·{' '}
                  {source.cadUnits
                    ? 'Drawing units: ' + source.cadUnits
                    : 'Drawing units unspecified'}
                </p>
              )}
              {source.errorCode && <p>{failure[source.errorCode]}</p>}
              {source.state === 'failed' && (
                <button
                  type="button"
                  disabled={retry.isPending}
                  onClick={() => retrySource(source)}
                >
                  Retry {source.title}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </details>
  );
}
