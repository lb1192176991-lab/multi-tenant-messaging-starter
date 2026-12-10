import type { ReactNode } from 'react';
import type { TenantSessionInfo } from '@/src/next-auth';
import { SignOutButton } from './SignOutButton';
import { Shell } from './Shell';
import { TenantNav } from './TenantNav';

export function OperatorShell({ children }: { children: ReactNode }) {
  return (
    <Shell
      tag="Operator"
      actions={
        <>
          <a className="btn btn-ghost btn-sm" href="/operator">
            Tenants
          </a>
          <a className="btn btn-ghost btn-sm" href="/operator/setup">
            Setup
          </a>
          <SignOutButton kind="operator" />
        </>
      }
    >
      {children}
    </Shell>
  );
}

export function TenantShell({ session, children }: { session: TenantSessionInfo; children: ReactNode }) {
  return (
    <Shell
      tag="Tenant"
      actions={
        <>
          <span className="muted">{session.email}</span>
          <SignOutButton kind="tenant" />
        </>
      }
    >
      <TenantNav />
      {children}
    </Shell>
  );
}
