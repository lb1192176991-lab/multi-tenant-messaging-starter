import type { Metadata } from 'next';
import { requireTenant } from '@/components/guards';
import { TenantShell } from '@/components/Shells';
import { TenantInbox } from '@/components/TenantInbox';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Messages' };

export default async function TenantPage() {
  const session = await requireTenant();
  return (
    <TenantShell session={session}>
      <TenantInbox tenantName={session.tenantName} />
    </TenantShell>
  );
}
