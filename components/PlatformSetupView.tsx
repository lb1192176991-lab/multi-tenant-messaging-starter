'use client';

import { api } from '@/lib/client/api';
import { ago, when } from '@/lib/client/format';
import { useAction, useLoad } from '@/lib/client/hooks';
import { setupBannerText } from '@/lib/client/setup';
import type { PlatformSetup } from '@/lib/client/types';
import { CopyBox } from './CopyBox';
import { ErrorNote, Loading } from './Feedback';
import { PageHead, Section } from './Layout';
import { Pill } from './Pill';
import { ChecklistRows } from './ReadinessChecklist';

export function PlatformSetupView() {
  const { data, error, loading, setData, reload } = useLoad<PlatformSetup>('/api/operator/setup');
  const refresh = useAction();

  const checkAgain = async () => {
    const result = await refresh.run(() => api<PlatformSetup>('/api/operator/setup/refresh', { method: 'POST' }));
    if (result.ok) setData(result.value);
    else await reload();
  };

  return (
    <>
      <PageHead
        eyebrow="Operator"
        title="Platform setup"
        lede="Checks the Sent organization before tenants are created and says what to do next. A tenant inherits its brand and campaign from the organization, and its webhook events arrive through the organization's webhook."
      >
        <button type="button" className="btn btn-ghost btn-sm" disabled={refresh.pending || loading} onClick={() => void checkAgain()}>
          {refresh.pending ? 'Checking' : 'Check again'}
        </button>
      </PageHead>

      {loading && (
        <section className="band pad">
          <Loading label="Checking the organization" />
        </section>
      )}

      {!data && error !== null && (
        <section className="band pad">
          <ErrorNote error={error} />
        </section>
      )}

      {data && (
        <>
          <Section id="summary" title="Summary">
            <div className="stack">
              <div className="chips">
                <Pill text={setupBannerText(data)} tone={data.canCreateTenants ? 'good' : 'bad'} />
                <Pill text={data.canCreateTenants ? 'Tenants can be created' : 'Fix the blocked items before creating tenants'} tone={data.canCreateTenants ? 'good' : 'bad'} />
                <Pill text={data.canRegisterUsNumbers ? 'Tenants can request a US number' : 'US numbers are not available yet'} tone={data.canRegisterUsNumbers ? 'good' : 'warn'} />
              </div>
              {data.organizationName && <p className="muted">Organization: {data.organizationName}</p>}
              {data.note && (
                <div className="notice" role="status">
                  <span>{data.note}</span>
                </div>
              )}
              <p className="muted">
                Checked <time dateTime={data.checkedAt}>{when(data.checkedAt)}</time> ({ago(data.checkedAt)}). The result is cached for up to 60 seconds. Expected webhook address: <span className="mono">{data.webhookAddress}</span>
              </p>
              <ErrorNote error={refresh.error ?? error} />
            </div>
          </Section>

          <Section id="checklist" title="Checklist">
            <ChecklistRows items={data.items} />
          </Section>

          {data.commands.length > 0 && (
            <Section id="commands" title="Commands" hint="Run the command on a machine that has SENT_DM_API_KEY in its .env. Copy the setting into the hosting environment.">
              <div className="stack">
                {data.commands.map((command) => (
                  <CopyBox key={command} value={command} label="Command or setting" />
                ))}
              </div>
            </Section>
          )}
        </>
      )}
    </>
  );
}
