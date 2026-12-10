'use client';

import { useState } from 'react';
import { ago, count, when } from '@/lib/client/format';
import { useLoad } from '@/lib/client/hooks';
import type { Readiness } from '@/lib/client/types';
import { Empty, ErrorNote, Loading } from './Feedback';
import { PageHead, Section } from './Layout';
import { Pill } from './Pill';
import { ReadinessChecklist } from './ReadinessChecklist';

export function TenantReadiness() {
  const { data, error, loading, reload } = useLoad<Readiness>('/api/tenant/readiness');
  const [checking, setChecking] = useState(false);

  const checkAgain = async () => {
    setChecking(true);
    await reload();
    setChecking(false);
  };

  return (
    <>
      <PageHead eyebrow="Readiness" title="Can this account send?" lede="Each step below must be done before texts reach recipients. Next steps are written out for every open item.">
        <button type="button" className="btn btn-ghost btn-sm" disabled={checking || loading} onClick={() => void checkAgain()}>
          {checking ? 'Checking' : 'Check again'}
        </button>
      </PageHead>

      {loading && (
        <section className="band pad">
          <Loading label="Checking readiness" />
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
                <Pill text={data.canSendHome ? 'Can send to the home country' : 'Cannot send to the home country yet'} tone={data.canSendHome ? 'good' : 'bad'} />
                <Pill text={data.canReceiveReplies ? 'Can receive replies' : 'One way only'} tone={data.canReceiveReplies ? 'good' : 'warn'} />
              </div>
              <p className="muted">
                Checked <time dateTime={data.checkedAt}>{when(data.checkedAt)}</time> ({ago(data.checkedAt)}). The result is cached for up to 60 seconds.
              </p>
              <ErrorNote error={error} />
            </div>
          </Section>

          <Section id="checklist" title="Checklist">
            <ReadinessChecklist readiness={data} templatesLink />
          </Section>

          <Section id="senders" title="Senders">
            {data.senders.length === 0 ? (
              <Empty title="No senders">This profile has no sender yet. The checklist above says what to do next.</Empty>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <caption className="sr-only">Senders by country</caption>
                  <thead>
                    <tr>
                      <th scope="col">Country</th>
                      <th scope="col">Type</th>
                      <th scope="col">Status</th>
                      <th scope="col">Numbers</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.senders.map((sender) => (
                      <tr key={`${sender.country}-${sender.numberType}`}>
                        <th scope="row">{sender.country}</th>
                        <td>{sender.numberType}</td>
                        <td>{sender.status}</td>
                        <td>{count(sender.numbers)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>
        </>
      )}
    </>
  );
}
