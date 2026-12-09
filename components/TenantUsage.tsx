'use client';

import { useId, useState } from 'react';
import { useLoad } from '@/lib/client/hooks';
import type { UsageReport } from '@/lib/client/types';
import { ErrorNote, Loading } from './Feedback';
import { PageHead, Section } from './Layout';
import { UsageTable } from './UsageTable';

const RANGES = [7, 30, 90] as const;

export function TenantUsage() {
  const [days, setDays] = useState<number>(30);
  const select = useId();
  const { data, error, loading, reload } = useLoad<UsageReport>(`/api/tenant/usage?days=${days}`);

  return (
    <>
      <PageHead eyebrow="Usage" title="Messages by day" lede="Counts and prices for this account, grouped by UTC day.">
        <div className="field">
          <label htmlFor={select}>Period</label>
          <select id={select} value={days} onChange={(event) => setDays(Number(event.target.value))}>
            {RANGES.map((range) => (
              <option key={range} value={range}>
                Last {range} days
              </option>
            ))}
          </select>
        </div>
      </PageHead>
      <Section id="usage" title={`Last ${days} days`}>
        {loading && <Loading label="Loading usage" />}
        {!data && error !== null && (
          <div className="stack">
            <ErrorNote error={error} />
            <div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void reload()}>
                Try again
              </button>
            </div>
          </div>
        )}
        {data && <UsageTable days={data.days} totals={data.totals} tenantView />}
      </Section>
    </>
  );
}
