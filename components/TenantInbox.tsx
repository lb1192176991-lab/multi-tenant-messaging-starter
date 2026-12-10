'use client';

import { useState } from 'react';
import { useLoad, useVisibleInterval } from '@/lib/client/hooks';
import { useMessageLog } from '@/lib/client/messages';
import type { ContactView, MessageStatus, PublicConfig, Readiness, TemplateView } from '@/lib/client/types';
import { ContactsPanel } from './ContactsPanel';
import { ErrorNote, Loading } from './Feedback';
import { PageHead } from './Layout';
import { MessageLogPanel } from './MessageLogPanel';
import { SendForm } from './SendForm';
import { ConfigGate } from './Shell';

export function TenantInbox({ tenantName }: { tenantName: string }) {
  return (
    <>
      <PageHead eyebrow="Messages" title={tenantName} lede="Send texts to your contacts and follow each one from sent to delivered." />
      <ConfigGate>{(config) => <Inbox config={config} />}</ConfigGate>
    </>
  );
}

function Inbox({ config }: { config: PublicConfig }) {
  const contacts = useLoad<{ contacts: ContactView[] }>('/api/tenant/contacts');
  const readiness = useLoad<Readiness>('/api/tenant/readiness');
  const templates = useLoad<{ templates: TemplateView[] }>('/api/tenant/templates');
  const [status, setStatus] = useState<MessageStatus | ''>('');
  const log = useMessageLog(status);
  const list = contacts.data?.contacts ?? [];

  useVisibleInterval(() => void log.refresh(), 10000);
  useVisibleInterval(() => void templates.reload(), 60000);

  return (
    <>
      {readiness.data && !readiness.data.canSendHome && (
        <section className="band pad">
          <div className="notice" role="status">
            <strong>Texts to {config.homeCountry} numbers cannot be delivered yet</strong>
            <span>
              Messages are accepted but will fail until a sender is set up. <a href="/tenant/readiness">See what is missing</a>.
            </span>
          </div>
        </section>
      )}

      <section className="band pad cols" aria-label="Contacts and sending">
        {contacts.loading ? (
          <Loading label="Loading contacts" />
        ) : contacts.data ? (
          <>
            <SendForm config={config} contacts={list} templates={{ items: templates.data?.templates ?? [], loading: templates.loading, error: templates.error }} onSent={() => void log.refresh()} />
            <ContactsPanel contacts={list} defaultCountryCode={config.defaultCountryCode} onChanged={() => void contacts.reload()} />
          </>
        ) : (
          <div className="stack">
            <ErrorNote error={contacts.error} />
            <div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => void contacts.reload()}>
                Try again
              </button>
            </div>
          </div>
        )}
      </section>

      <section className="band pad" aria-labelledby="log-title">
        <MessageLogPanel log={log} status={status} onStatus={setStatus} />
      </section>
    </>
  );
}
