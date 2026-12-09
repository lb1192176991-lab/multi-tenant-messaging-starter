import type { Metadata } from 'next';
import { requireTenant } from '@/components/guards';
import { PageHead, Section } from '@/components/Layout';
import { PasswordForm } from '@/components/PasswordForm';
import { TenantShell } from '@/components/Shells';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Settings' };

export default async function SettingsPage() {
  const session = await requireTenant();
  return (
    <TenantShell session={session}>
      <PageHead eyebrow="Settings" title="Account" lede={`Signed in as ${session.email} for ${session.tenantName}.`} />
      <Section id="password" title="Change password">
        <PasswordForm />
      </Section>
    </TenantShell>
  );
}
