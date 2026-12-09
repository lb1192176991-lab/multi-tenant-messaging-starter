import type { ReactNode } from 'react';

export function Topbar({ name, tag, sandbox, children }: { name: string; tag?: string; sandbox: boolean; children?: ReactNode }) {
  return (
    <header className="topbar">
      <div className="topbar-inner">
        <div className="brand">
          <span className="logo" aria-hidden="true">
            <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
              <path d="M5 12l5 5 9-10" />
            </svg>
          </span>
          <a href="/">{name}</a>
          {tag && <span className="tag">{tag}</span>}
          {sandbox && (
            <span className="mode sandbox" role="status">
              Sandbox, nothing is delivered
            </span>
          )}
        </div>
        <div className="top-actions">{children}</div>
      </div>
    </header>
  );
}
