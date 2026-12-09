import type { Metadata } from 'next';
import { CreateTenantForm } from '@/components/CreateTenantForm';
import { requireOperator } from '@/components/guards';
import { PageHead } from '@/components/Layout';
import { RollLink } from '@/components/Roll';
import { OperatorShell } from '@/components/Shells';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'New tenant' };

export default async function NewTenantPage() {
  await requireOperator();
  return (
    <OperatorShell>
      <PageHead eyebrow="Operator" title="New tenant" lede="Gives one business an owner login and a Sent sender profile. The profile is new, or an existing one of your organization.">
        <RollLink className="btn-ghost btn-sm" text="All tenants" href="/operator" />
      </PageHead>
      <CreateTenantForm />
    </OperatorShell>
  );
}
