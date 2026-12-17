'use client';

import { JobsiteMediaPage } from '@fieldline/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorHint, isApiError } from '../../lib/api';
import { SessionProvider, useApi, useMe } from '../../lib/session';
import { JobsitePhotoIntake } from '../enterprise/JobsitePhotoIntake';

const accessSchema = JobsiteMediaPage.pick({
  canUpload: true,
  maxBytes: true,
  maxVideoDurationMs: true,
});

export function DispatchFieldPhotos({
  reservationId,
  journalRevision,
}: {
  reservationId: string;
  journalRevision: number;
}) {
  const path = '/v1/portal/vendor/dispatch-field/' + reservationId + '/media';
  const { data: me } = useMe();
  const { api } = useApi();
  const client = useQueryClient();
  const [notice, setNotice] = useState('');
  const access = useQuery({
    queryKey: ['portal', me?.activeOrgId, me?.user.id, 'dispatch-photos', reservationId],
    queryFn: () => api.get(path, { schema: accessSchema }),
    enabled: Boolean(me?.activeOrgId),
    retry: false,
  });
  if (!me || !access.data?.canUpload) {
    if (
      access.isError &&
      !(
        isApiError(access.error) &&
        (access.error.status === 404 || access.error.code === 'feature_unavailable')
      )
    )
      return <p role="alert">{errorHint(access.error)}</p>;
    return null;
  }
  return (
    <SessionProvider me={me}>
      <JobsitePhotoIntake
        key={me.activeOrgId + ':' + me.user.id + ':' + reservationId}
        path={path}
        projectId={reservationId}
        maxBytes={access.data.maxBytes}
        maxVideoDurationMs={null}
        dispatchFieldRevision={journalRevision}
        onUploaded={(filename) => {
          setNotice(filename + ' received for safety scanning.');
          void client.invalidateQueries({
            queryKey: ['portal', me.activeOrgId, me.user.id, 'dispatch-completion', reservationId],
          });
        }}
        onAccessLost={() => {
          setNotice('Access changed. Your saved photo remains on this device for support review.');
          void client.invalidateQueries({
            queryKey: ['portal', me.activeOrgId, me.user.id, 'dispatch-field-today'],
          });
        }}
      />
      {notice && <p role="status">{notice}</p>}
    </SessionProvider>
  );
}
