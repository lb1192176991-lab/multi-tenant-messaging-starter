import type { Metadata } from 'next';
import { requireTenant } from '@/components/guards';
import { TenantShell } from '@/components/Shells';
import { TenantTemplates } from '@/components/TenantTemplates';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Templates' };

export default async function Page() {
  const session = await requireTenant();
  return (
    <TenantShell session={session}>
      <TenantTemplates />
    </TenantShell>
  );
}
