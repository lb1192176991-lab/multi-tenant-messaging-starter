import 'server-only';
import { redirect } from 'next/navigation';
import { operatorSession, type TenantSessionInfo, tenantSession } from '@/src/next-auth';

export async function requireOperator(): Promise<void> {
  const { signedIn } = await operatorSession();
  if (!signedIn) redirect('/operator');
}

export async function requireTenant(): Promise<TenantSessionInfo> {
  const session = await tenantSession();
  if (!session) redirect('/tenant/login');
  return session;
}
