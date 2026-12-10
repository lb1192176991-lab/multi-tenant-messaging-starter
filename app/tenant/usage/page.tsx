import type { Metadata } from 'next';
import { requireTenant } from '@/components/guards';
import { TenantShell } from '@/components/Shells';
import { TenantUsage } from '@/components/TenantUsage';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Usage' };

export default async function Page() {
  const session = await requireTenant();
  return (
    <TenantShell session={session}>
      <TenantUsage />
    </TenantShell>
  );
}
