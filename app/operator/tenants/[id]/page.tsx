import type { Metadata } from 'next';
import { requireOperator } from '@/components/guards';
import { OperatorShell } from '@/components/Shells';
import { TenantDetailView } from '@/components/TenantDetailView';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Tenant' };

export default async function TenantPage({ params }: { params: Promise<{ id: string }> }) {
  await requireOperator();
  const { id } = await params;
  return (
    <OperatorShell>
      <TenantDetailView id={id} />
    </OperatorShell>
  );
}
