'use client';

import { useEffect, useRef, useState } from 'react';
import { api, ApiError } from '@/lib/client/api';
import { useLoad } from '@/lib/client/hooks';
import { when } from '@/lib/client/format';
import { originDetail, originLabel } from '@/lib/client/profile-link';
import type { DeleteTenantResponse, Readiness, TenantDetail, TenantSummary } from '@/lib/client/types';
import { Empty, ErrorNote, Loading } from './Feedback';
import { OneTimePassword } from './CopyBox';
import { PageHead, Section } from './Layout';
import { MessageList } from './MessageList';
import { TenantStatusPill } from './Pill';
import { ReadinessChecklist } from './ReadinessChecklist';
import { RollLink } from './Roll';
import { TenantActions } from './TenantActions';
import { UsageTable } from './UsageTable';

export function TenantDetailView({ id }: { id: string }) {
  const { data, error, loading, reload, setData } = useLoad<TenantDetail>(`/api/operator/tenants/${encodeURIComponent(id)}`);
  const [password, setPassword] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<DeleteTenantResponse | null>(null);
  const checked = useRef<string | null>(null);

  // The server only returns a readiness it already holds. Ask for a fresh one once when there is none.
  useEffect(() => {
    if (!data?.profileId || data.readiness || checked.current === data.id) return;
    checked.current = data.id;
    api<{ tenant: TenantSummary; readiness: Readiness }>(`/api/operator/tenants/${encodeURIComponent(data.id)}/refresh`, { method: 'POST' })
      .then((result) => setData({ ...data, ...result.tenant, readiness: result.readiness }))
      .catch(() => undefined);
  }, [data, setData]);

  if (deleted) {
    return (
      <Section id="deleted" title="Tenant deleted">
        <div className="stack">
          <p role="status">{deleted.message}</p>
          <div className="head-actions">
            <RollLink className="btn-primary btn-sm" text="All tenants" href="/operator" />
          </div>
        </div>
      </Section>
    );
  }

  if (loading) {
    return (
      <section className="band pad">
        <Loading label="Loading tenant" />
      </section>
    );
  }

  if (!data) {
    const missing = error instanceof ApiError && error.status === 404;
    return (
      <section className="band pad stack">
        <ErrorNote error={error} />
        <div className="head-actions">
          {!missing && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>
              Try again
            </button>
          )}
          <RollLink className="btn-ghost btn-sm" text="All tenants" href="/operator" />
        </div>
      </section>
    );
  }

  const owner = data.users[0]?.email ?? data.ownerEmail;
  const linked = data.profileOrigin === 'linked';
  const atSent = 'Set on the Sent profile';

  return (
    <>
      <PageHead eyebrow="Tenant" title={data.name}>
        <RollLink className="btn-ghost btn-sm" text="All tenants" href="/operator" />
      </PageHead>

      <Section id="profile" title="Profile">
        <div className="stack">
          <div className="trow" style={{ gridTemplateColumns: 'auto minmax(0, 1fr)' }}>
            <TenantStatusPill status={data.status} />
            <span className="muted">{data.statusDetail}</span>
          </div>
          {data.status === 'failed' && data.failureReason && (
            <div className="notice bad" role="status">
              <strong>Creation failed</strong>
              <span>{data.failureReason}</span>
            </div>
          )}
          <dl className="details">
            <div>
              <dt>Sent profile id</dt>
              <dd className="mono">{data.profileId ?? 'Not created'}</dd>
            </div>
            <div>
              <dt>Profile</dt>
              <dd>{originLabel(data.profileOrigin)}</dd>
            </div>
            <div>
              <dt>Sender name</dt>
              <dd>{data.shortName}</dd>
            </div>
            <div>
              <dt>Brand and campaign</dt>
              <dd>{linked ? atSent : data.inheritCompliance ? "Organization's" : "The tenant's own"}</dd>
            </div>
            <div>
              <dt>Billing</dt>
              <dd>{linked ? atSent : data.billing === 'organization' ? 'Organization' : 'Tenant'}</dd>
            </div>
            <div>
              <dt>US number</dt>
              <dd>{linked ? atSent : data.usNumber ? 'requested' : 'none'}</dd>
            </div>
            <div>
              <dt>Created</dt>
              <dd>{when(data.createdAt)}</dd>
            </div>
          </dl>
          {data.profileId && <p className="muted">{originDetail(data.profileOrigin)}</p>}
          <TenantActions
            tenant={data}
            onChange={(patch) => setData({ ...data, ...patch })}
            onPassword={setPassword}
            onDeleted={setDeleted}
          />
          {password !== null && (
            <div className="stack">
              <h3 style={{ fontSize: 15, fontWeight: 500 }}>New owner password for {owner}</h3>
              <OneTimePassword email={owner} password={password} />
            </div>
          )}
        </div>
      </Section>

      <Section id="readiness" title="Readiness" hint="What this tenant needs before it can send texts to the home country.">
        {data.readiness ? (
          <div className="stack">
            <ReadinessChecklist readiness={data.readiness} />
            <p className="muted">Checked {when(data.readiness.checkedAt)}</p>
          </div>
        ) : (
          <Empty title="Not checked yet">Use Refresh readiness to ask Sent for the current state.</Empty>
        )}
      </Section>

      <Section id="usage" title="Usage by day" hint="The last 30 days.">
        <UsageTable days={data.usageByDay} totals={data.usage30d} />
      </Section>

      <Section id="messages" title="Recent messages">
        {data.recentMessages.length === 0 ? <Empty title="No messages yet" /> : <MessageList messages={data.recentMessages} />}
      </Section>

      <Section id="users" title="Owner users">
        {data.users.length === 0 ? (
          <Empty title="No users" />
        ) : (
          <ul className="list">
            {data.users.map((user) => (
              <li key={user.id} className="contact-row">
                <div>
                  <strong>{user.email}</strong>
                  <span className="muted">Added {when(user.createdAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
