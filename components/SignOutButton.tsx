'use client';

import { api } from '@/lib/client/api';
import { useAction } from '@/lib/client/hooks';

export function SignOutButton({ kind }: { kind: 'operator' | 'tenant' }) {
  const logout = useAction();

  const signOut = async () => {
    const result = await logout.run(() => api(`/api/${kind}/logout`, { method: 'POST' }));
    if (result.ok) window.location.href = kind === 'operator' ? '/operator' : '/tenant/login';
  };

  return (
    <button type="button" className="btn btn-ghost btn-sm" disabled={logout.pending} onClick={signOut}>
      Sign out
    </button>
  );
}
