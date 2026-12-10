'use client';

import { useState } from 'react';
import { api } from '@/lib/client/api';
import { count, price, plural } from '@/lib/client/format';
import { useAction, useLoad, useVisibleInterval } from '@/lib/client/hooks';
import { EMPTY_STATES } from '@/lib/client/guide';
import { SETUP_PATH, setupBannerText, setupBannerTone } from '@/lib/client/setup';
import type { PlatformSetup, TenantList, TenantSummary } from '@/lib/client/types';
import { ErrorNote, Loading } from './Feedback';
import { GettingStarted } from './GettingStarted';
import { PageHead, Section, Tiles } from './Layout';
import { TenantStatusPill } from './Pill';
import { RollLink } from './Roll';

// The empty list of a new platform: the one action to take, and where to check first.
function FirstTenantCard() {
  const state = EMPTY_STATES.tenants;
  return (
    <div className="card entry">
      <h3 id="first-tenant-title" tabIndex={-1}>
        {state.title}
      </h3>
      <p>{state.next}</p>
      <p className="muted">
        Check <a href={SETUP_PATH}>Platform setup</a> first. It shows whether the organization is ready to host tenants.
      </p>
      <RollLink className="btn-primary" text={state.linkText} href={state.href} />
    </div>
  );
}

// A compact line above the tenants. A setup that cannot be read shows a neutral line, so the page never fails because of it.
function SetupBanner() {
  const setup = useLoad<PlatformSetup>('/api/operator/setup');
  if (setup.loading) return null;
  const tone = setup.data ? setupBannerTone(setup.data) : null;
  return (
    <section className="band pad">
      <div className={`notice ${tone ?? ''}`.trim()} role="status">
        <span>
          <strong>{setup.data ? setupBannerText(setup.data) : 'Platform setup: could not be read'}</strong>
          {setup.data && !setup.data.canCreateTenants && ' Something blocks creating tenants.'}{' '}
          <a href={SETUP_PATH}>Open Platform setup</a>
        </span>
      </div>
    </section>
  );
}

export function OperatorDashboard() {
  const list = useLoad<TenantList>('/api/operator/tenants');
  const retry = useAction();
  const [retrying, setRetrying] = useState<string | null>(null);
  const data = list.data;

  useVisibleInterval(() => void list.reload(), 10000, (data?.totals.provisioning ?? 0) > 0);

  const retryTenant = async (tenant: TenantSummary) => {
    setRetrying(tenant.id);
    const result = await retry.run(() => api(`/api/operator/tenants/${tenant.id}/retry`, { method: 'POST' }));
    setRetrying(null);
    if (result.ok) await list.reload();
  };

  return (
    <>
      <PageHead eyebrow="Operator" title="Tenants" lede="Each tenant is one Sent sender profile with its own contacts and messages.">
        <RollLink className="btn-primary" text="New tenant" href="/operator/tenants/new" />
      </PageHead>

      <SetupBanner />

      {list.loading && (
        <section className="band pad">
          <Loading label="Loading tenants" />
        </section>
      )}

      {!data && list.error !== null && (
        <section className="band pad stack">
          <ErrorNote error={list.error} />
          <div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void list.reload()}>
              Try again
            </button>
          </div>
        </section>
      )}

      {data && data.tenants.length === 0 && <GettingStarted />}

      {data && (
        <>
          <Section id="totals" title="Overview" hint="Usage covers the last 30 days. Prices are as reported by Sent.">
            <Tiles
              items={[
                { label: 'Tenants', value: count(data.totals.tenants) },
                { label: 'Ready', value: count(data.totals.ready), tone: 'good' },
                { label: 'Needs attention', value: count(data.totals.needsAttention), tone: data.totals.needsAttention ? 'warn' : undefined },
                { label: 'Provisioning', value: count(data.totals.provisioning) },
                { label: 'Failed', value: count(data.totals.failed), tone: data.totals.failed ? 'bad' : undefined },
              ]}
            />
            <Tiles
              items={[
                { label: 'Sent, 30 days', value: count(data.totals.usage30d.sent) },
                { label: 'Delivered, 30 days', value: count(data.totals.usage30d.delivered) },
                { label: 'Failed, 30 days', value: count(data.totals.usage30d.failed) },
                { label: 'Price, 30 days', value: price(data.totals.usage30d.price) ?? '0.00' },
              ]}
            />
          </Section>

          <Section id="tenants" title={plural(data.tenants.length, 'tenant')}>
            <div className="stack">
              {retry.error !== null && <ErrorNote error={retry.error} />}
              {list.error !== null && <ErrorNote error={list.error} />}
              {data.tenants.length === 0 ? (
                <FirstTenantCard />
              ) : (
                <ul className="list">
                  {data.tenants.map((tenant) => (
                    <TenantRow key={tenant.id} tenant={tenant} busy={retrying === tenant.id} disabled={retry.pending} onRetry={() => void retryTenant(tenant)} />
                  ))}
                </ul>
              )}
            </div>
          </Section>
        </>
      )}
    </>
  );
}

interface RowProps {
  tenant: TenantSummary;
  busy: boolean;
  disabled: boolean;
  onRetry: () => void;
}

function TenantRow({ tenant, busy, disabled, onRetry }: RowProps) {
  const usage = tenant.usage30d;
  return (
    <li className={`trow ${tenant.status === 'failed' ? 'failed' : ''}`.trim()}>
      <div className="cell">
        <strong>{tenant.name}</strong>
        <span className="muted">
          Sender {tenant.shortName}
          {tenant.profileOrigin === 'linked' && ', linked profile'}
          {tenant.ownerEmail && `, owner ${tenant.ownerEmail}`}
        </span>
      </div>
      <div className="cell">
        <TenantStatusPill status={tenant.status} />
        <span className="muted">{tenant.statusDetail}</span>
      </div>
      <div className="cell">
        <span className="nums">
          <span>
            <b>{count(usage.sent)}</b> sent
          </span>
          <span>
            <b>{count(usage.delivered)}</b> delivered
          </span>
          <span>
            <b>{count(usage.failed)}</b> failed
          </span>
        </span>
        <span className="muted">Price {price(usage.price) ?? '0.00'}, last 30 days</span>
      </div>
      <div className="actions">
        {tenant.status === 'failed' && !tenant.profileId && (
          <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={onRetry} aria-label={`Retry creating ${tenant.name}`}>
            {busy ? 'Retrying' : 'Retry'}
          </button>
        )}
        <a className="btn btn-ghost btn-sm" href={`/operator/tenants/${tenant.id}`} aria-label={`Open ${tenant.name}`}>
          Open
        </a>
      </div>
    </li>
  );
}
