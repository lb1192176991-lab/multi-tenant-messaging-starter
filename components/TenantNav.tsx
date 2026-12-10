'use client';

import { usePathname } from 'next/navigation';

const LINKS = [
  { href: '/tenant', label: 'Messages' },
  { href: '/tenant/templates', label: 'Templates' },
  { href: '/tenant/readiness', label: 'Readiness' },
  { href: '/tenant/usage', label: 'Usage' },
  { href: '/tenant/settings', label: 'Settings' },
] as const;

export function TenantNav() {
  const pathname = usePathname();
  return (
    <div className="band nav-band">
      <nav className="tabs" aria-label="Tenant sections">
        {LINKS.map((link) => (
          <a key={link.href} href={link.href} aria-current={pathname === link.href ? 'page' : undefined}>
            {link.label}
          </a>
        ))}
      </nav>
    </div>
  );
}
