'use client';

import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { useLoad } from '@/lib/client/hooks';
import type { PublicConfig } from '@/lib/client/types';
import { ErrorNote, Loading } from './Feedback';
import { Topbar } from './Topbar';

interface ConfigState {
  config: PublicConfig | null;
  error: unknown;
  reload: () => Promise<void>;
}

const ConfigContext = createContext<ConfigState | null>(null);

interface ShellProps {
  tag?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Shell({ tag, actions, children }: ShellProps) {
  const { data, error, reload } = useLoad<PublicConfig>('/api/config');
  const state = useMemo(() => ({ config: data, error, reload }), [data, error, reload]);

  return (
    <ConfigContext.Provider value={state}>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <Topbar name={data?.platformName ?? 'Messaging platform'} tag={tag} sandbox={data?.sandbox === true}>
        {actions}
      </Topbar>
      <main id="main" className="frame">
        {children}
        {data && (data.privacyUrl || data.termsUrl) && (
          <footer className="band pad">
            <nav className="footer-links" aria-label="Legal">
              {data.privacyUrl && <a href={data.privacyUrl}>Privacy</a>}
              {data.termsUrl && <a href={data.termsUrl}>Terms</a>}
            </nav>
          </footer>
        )}
      </main>
    </ConfigContext.Provider>
  );
}

export function ConfigGate({ children }: { children: (config: PublicConfig) => ReactNode }) {
  const state = useContext(ConfigContext);
  if (!state) throw new Error('ConfigGate needs a Shell around it.');
  if (state.config) return <>{children(state.config)}</>;
  if (state.error) {
    return (
      <section className="band pad stack">
        <ErrorNote error={state.error} />
        <div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void state.reload()}>
            Try again
          </button>
        </div>
      </section>
    );
  }
  return (
    <section className="band pad">
      <Loading label="Loading settings" />
    </section>
  );
}
