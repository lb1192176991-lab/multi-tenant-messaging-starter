import 'server-only';
import { cookies } from 'next/headers';
import { getRuntime } from './runtime';
import { OPERATOR_COOKIE, TENANT_COOKIE } from './sessions';

export interface TenantSessionInfo {
  tenantId: string;
  tenantName: string;
  email: string;
}

async function cookieHeader(name: string): Promise<string | null> {
  const value = (await cookies()).get(name)?.value;
  return value ? `${name}=${value}` : null;
}

// Used by server components to decide what to render or where to redirect.
export async function operatorSession(): Promise<{ signedIn: boolean }> {
  const { sessions } = await getRuntime();
  return { signedIn: sessions.readOperator(await cookieHeader(OPERATOR_COOKIE), Date.now()) };
}

// The cookie names a tenant and a user and is bound to the user's password hash. Both rows must still exist and the
// hash must be unchanged, so deleting a tenant or changing a password ends its older sessions.
export async function tenantSession(): Promise<TenantSessionInfo | null> {
  const { sessions, store } = await getRuntime();
  const claims = sessions.readTenant(await cookieHeader(TENANT_COOKIE), Date.now());
  if (!claims) return null;
  const [user, tenant] = await Promise.all([store.getUser(claims.userId), store.getTenant(claims.tenantId)]);
  if (!user || !tenant || user.tenantId !== tenant.id || !sessions.tenantBindingMatches(claims, user.passwordHash)) return null;
  return { tenantId: tenant.id, tenantName: tenant.name, email: user.email };
}
