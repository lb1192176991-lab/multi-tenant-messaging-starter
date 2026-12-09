import type { Metadata } from 'next';
import { requireOperator } from '@/components/guards';
import { PlatformSetupView } from '@/components/PlatformSetupView';
import { OperatorShell } from '@/components/Shells';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Platform setup' };

export default async function PlatformSetupPage() {
  await requireOperator();
  return (
    <OperatorShell>
      <PlatformSetupView />
    </OperatorShell>
  );
}
