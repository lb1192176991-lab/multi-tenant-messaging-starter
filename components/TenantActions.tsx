'use client';

import { useState } from 'react';
import { api } from '@/lib/client/api';
import { useAction } from '@/lib/client/hooks';
import { deleteLabel, deleteWarning } from '@/lib/client/profile-link';
import type { DeleteTenantResponse, Readiness, TenantDetail, TenantSummary } from '@/lib/client/types';
import { ConfirmDialog } from './ConfirmDialog';
import { ErrorNote } from './Feedback';

interface Props {
  tenant: TenantDetail;
  onChange: (patch: Partial<TenantDetail>) => void;
  onPassword: (password: string) => void;
  // Gets the answer of the delete, which says whether the Sent profile was deleted or left on Sent.
  onDeleted: (result: DeleteTenantResponse) => void;
}

type Open = 'reset' | 'delete' | null;

export function TenantActions({ tenant, onChange, onPassword, onDeleted }: Props) {
  const base = `/api/operator/tenants/${encodeURIComponent(tenant.id)}`;
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState('');
  const retry = useAction();
  const refresh = useAction();
  const reset = useAction();
  const remove = useAction();

  const close = () => {
    setOpen(null);
    reset.clear();
    remove.clear();
  };

  const retryCreate = async () => {
    setNotice('');
    const result = await retry.run(() => api<{ tenant: TenantSummary }>(`${base}/retry`, { method: 'POST' }));
    if (result.ok) {
      onChange(result.value.tenant);
      setNotice('Retry finished. Check the status above.');
    }
  };

  const refreshReadiness = async () => {
    setNotice('');
    const result = await refresh.run(() => api<{ tenant: TenantSummary; readiness: Readiness }>(`${base}/refresh`, { method: 'POST' }));
    if (result.ok) {
      onChange({ ...result.value.tenant, readiness: result.value.readiness });
      setNotice('Readiness refreshed.');
    }
  };

  const resetPassword = async () => {
    const result = await reset.run(() => api<{ ownerPassword: string }>(`${base}/reset-password`, { method: 'POST' }));
    if (result.ok) {
      onPassword(result.value.ownerPassword);
      setNotice('');
      close();
    }
  };

  const deleteTenant = async () => {
    const result = await remove.run(() => api<DeleteTenantResponse>(base, { method: 'DELETE' }));
    if (result.ok) onDeleted(result.value);
  };

  const canRetry = tenant.status === 'failed' && !tenant.profileId;
  const busy = retry.pending || refresh.pending;

  return (
    <div className="stack">
      <div className="head-actions">
        {canRetry && (
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={retryCreate}>
            {retry.pending ? 'Retrying' : 'Retry creating the profile'}
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" disabled={busy || !tenant.profileId} onClick={refreshReadiness}>
          {refresh.pending ? 'Refreshing' : 'Refresh readiness'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen('reset')}>
          Reset owner password
        </button>
        <button type="button" className="btn btn-ghost btn-danger btn-sm" onClick={() => setOpen('delete')}>
          {deleteLabel(tenant.profileOrigin)}
        </button>
      </div>
      <p className="muted" role="status">
        {notice}
      </p>
      <ErrorNote error={retry.error ?? refresh.error} />

      <ConfirmDialog open={open === 'reset'} title="Reset the owner password?" confirmLabel="Reset password" pending={reset.pending} error={reset.error} onConfirm={resetPassword} onClose={close}>
        <p>A new one time password is created for the owner of {tenant.name}. The old password stops working. Other sessions stay signed in.</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={open === 'delete'}
        title={tenant.profileOrigin === 'linked' ? `Unlink and delete ${tenant.name}?` : `Delete ${tenant.name}?`}
        confirmLabel={deleteLabel(tenant.profileOrigin)}
        danger
        pending={remove.pending}
        error={remove.error}
        onConfirm={deleteTenant}
        onClose={close}
      >
        <p>{deleteWarning(tenant.profileOrigin, tenant.name)}</p>
        {tenant.profileOrigin === 'created' && tenant.usNumber && (
          <p>A US number was requested for this tenant. It is released to Sent's pool when the profile is deleted. Sent may give it to another account, so it cannot be promised back.</p>
        )}
      </ConfirmDialog>
    </div>
  );
}
