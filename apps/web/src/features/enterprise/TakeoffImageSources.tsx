'use client';

import {
  TAKEOFF_IMAGE_MAX_BYTES,
  TakeoffImageSource,
  TakeoffImageSources as TakeoffImageSourcesSchema,
  UploadTakeoffImageSource,
} from '@fieldline/contracts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { errorHint } from '../../lib/api';
import { useApi } from '../../lib/session';

type Source = z.infer<typeof TakeoffImageSource>;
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
  infected: 'The scan rejected the file. Choose a different image.',
  invalid_image: 'Choose a readable PNG or JPEG within the supported dimensions.',
  storage_unavailable: 'The private file store is unavailable. Retry processing.',
  project_unavailable: 'Project access is unavailable. Retry when access is restored.',
};

function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('Could not read the selected image.'));
    reader.onabort = () => reject(new Error('The image read was interrupted.'));
    reader.readAsDataURL(file);
  });
}

export function TakeoffImageSources({
  path,
  sourcesKey,
}: {
  path: string;
  sourcesKey: readonly unknown[];
}) {
  const { api } = useApi();
  const cache = useQueryClient();
  const target = path + '/image-sources';
  const key = [...sourcesKey, 'images'];
  const state = useQuery({
    queryKey: key,
    queryFn: () => api.get(target, { schema: TakeoffImageSourcesSchema }),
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
    mutationFn: (input: Upload) => api.post(target, input, { schema: TakeoffImageSource }),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const retry = useMutation({
    mutationFn: ({ source, id }: NonNullable<typeof retryAttempt.current>) =>
      api.post(
        target + '/' + source.id + '/retry',
        { clientRequestId: id },
        { ifMatch: source.revision, schema: TakeoffImageSource },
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
    const file = fields.get('image');
    const title = String(fields.get('title') ?? '');
    if (!(file instanceof File) || !file.size || file.size > TAKEOFF_IMAGE_MAX_BYTES) {
      setError('Choose a PNG or JPEG of 8 MiB or less.');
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
          ? (cause.issues[0]?.message ?? 'Check the selected image.')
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
      <summary>Add a plan image</summary>
      <form
        className="enterprise-form"
        aria-label="Upload a plan image"
        onSubmit={(event) => void submit(event)}
      >
        <label>
          Image title <input name="title" maxLength={180} required />
        </label>
        <label>
          PNG or JPEG plan image{' '}
          <input name="image" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" required />
        </label>
        {error && (
          <p role="alert" className="enterprise-error">
            {error}
          </p>
        )}
        <button type="submit" disabled={reading || upload.isPending}>
          {reading ? 'Preparing upload…' : 'Queue image for scanning'}
        </button>
      </form>
      {state.isPending && <p role="status">Loading plan images…</p>}
      {state.isError && (
        <div>
          <p role="alert">{errorHint(state.error)}</p>
          <button type="button" onClick={() => void state.refetch()}>
            Retry loading plan images
          </button>
        </div>
      )}
      {retry.error && (
        <p role="alert" className="enterprise-error">
          {errorHint(retry.error)}
        </p>
      )}
      {(state.data?.items.length ?? 0) > 0 && (
        <ul aria-label="Plan image processing" className="enterprise-stack">
          {state.data?.items.map((source) => (
            <li key={source.id}>
              <p>
                <strong>{source.title}</strong> · {status[source.state]}
              </p>
              {source.widthPixels && source.heightPixels && (
                <p>
                  {source.widthPixels} × {source.heightPixels} pixels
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
