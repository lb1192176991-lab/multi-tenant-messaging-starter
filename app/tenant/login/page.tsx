import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { PageHead, Section } from '@/components/Layout';
import { Shell } from '@/components/Shell';
import { SignInForm } from '@/components/SignInForm';
import { tenantSession } from '@/src/next-auth';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Tenant sign in' };

export default async function TenantLoginPage({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  if (await tenantSession()) redirect('/tenant');
  return (
    <Shell tag="Tenant">
      <PageHead eyebrow="Tenant" title="Sign in" lede="Use the email and password the platform operator gave you." />
      <Section id="sign-in" title="Your account">
        <SignInForm kind="tenant" expired={(await searchParams).expired === '1'} />
      </Section>
    </Shell>
  );
}
