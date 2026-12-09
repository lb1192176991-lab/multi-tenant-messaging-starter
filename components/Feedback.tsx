import type { ReactNode } from 'react';
import { ApiError } from '@/lib/client/api';
import { errorMessage } from '@/lib/client/format';

export function ErrorNote({ error }: { error: unknown }) {
  if (error === null || error === undefined) return null;
  const fix = error instanceof ApiError ? error.fix : undefined;
  return (
    <div className="error-note" role="alert">
      <strong>{errorMessage(error)}</strong>
      {fix && <span>{fix}</span>}
    </div>
  );
}

export function Loading({ label }: { label: string }) {
  return (
    <div className="loading" role="status">
      <span className="skeleton" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function Empty({ title, children, href, linkText }: { title: string; children?: ReactNode; href?: string; linkText?: string }) {
  return (
    <div className="empty">
      <strong>{title}</strong>
      {children && <span>{children}</span>}
      {href && linkText && (
        <a className="btn btn-ghost btn-sm" href={href}>
          {linkText}
        </a>
      )}
    </div>
  );
}

// An empty state from lib/client/guide.ts: what is missing, then the next step with its link.
export function EmptyStep({ state }: { state: { title: string; next: string; href?: string; linkText?: string } }) {
  return (
    <Empty title={state.title} href={state.href} linkText={state.linkText}>
      {state.next}
    </Empty>
  );
}
