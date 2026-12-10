import type { Metadata } from 'next';
import { requireTenant } from '@/components/guards';
import { TenantShell } from '@/components/Shells';
import { TenantReadiness } from '@/components/TenantReadiness';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Readiness' };

export default async function Page() {
  const session = await requireTenant();
  return (
    <TenantShell session={session}>
      <TenantReadiness />
    </TenantShell>
  );
}
