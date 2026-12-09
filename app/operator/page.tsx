import type { Metadata } from 'next';
import { OperatorDashboard } from '@/components/OperatorDashboard';
import { OperatorShell } from '@/components/Shells';
import { PageHead, Section } from '@/components/Layout';
import { Shell } from '@/components/Shell';
import { SignInForm } from '@/components/SignInForm';
import { operatorSession } from '@/src/next-auth';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Operator' };

export default async function OperatorPage({ searchParams }: { searchParams: Promise<{ expired?: string }> }) {
  const { signedIn } = await operatorSession();
  if (signedIn) {
    return (
      <OperatorShell>
        <OperatorDashboard />
      </OperatorShell>
    );
  }
  return (
    <Shell tag="Operator">
      <PageHead eyebrow="Operator" title="Sign in" lede="Use the operator password set for this platform. Only staff should sign in here." />
      <Section id="sign-in" title="Operator password">
        <SignInForm kind="operator" expired={(await searchParams).expired === '1'} />
      </Section>
    </Shell>
  );
}
