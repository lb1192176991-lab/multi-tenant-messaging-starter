// Small helpers that turn a PlatformSetup into what the operator pages show. They are pure so the tests can run them.

import type { PlatformSetup, PlatformSetupId } from './types';

export const SETUP_PATH = '/operator/setup';

export interface SetupProgress {
  done: number;
  total: number;
  // True when the setup says tenants cannot be created yet.
  blocksTenants: boolean;
}

export function setupProgress(setup: PlatformSetup): SetupProgress {
  return { done: setup.items.filter((item) => item.state === 'done').length, total: setup.items.length, blocksTenants: !setup.canCreateTenants };
}

export const setupBannerText = (setup: PlatformSetup): string => {
  const { done, total } = setupProgress(setup);
  return `Platform setup: ${done} of ${total} done`;
};

export type BannerTone = 'good' | 'bad' | 'warn';

// Red when something blocks creating tenants, green otherwise.
export const setupBannerTone = (setup: PlatformSetup): BannerTone => (setup.canCreateTenants ? 'good' : 'bad');

export interface UsNumberOption {
  enabled: boolean;
  // Why the option is off. Null while it is on.
  reason: string | null;
}

const WHAT_IS_MISSING: Partial<Record<PlatformSetupId, Record<'blocked' | 'pending', string>>> = {
  brand: { blocked: 'the organization has no registered brand', pending: 'the organization brand is not registered yet' },
  campaign: { blocked: 'the organization has no registered campaign', pending: 'the organization campaign is still in review' },
};

// A US number needs the organization's brand and campaign. When the setup could not be read, or the item that decides it
// could not be read, the option stays on and Sent gives the answer when the tenant is created.
export function usNumberOption(setup: PlatformSetup | null): UsNumberOption {
  if (setup === null || setup.canRegisterUsNumbers) return { enabled: true, reason: null };
  const missing = setup.items
    .filter((item) => (item.id === 'brand' || item.id === 'campaign') && item.state !== 'done' && !setup.unread.includes(item.id))
    .map((item) => WHAT_IS_MISSING[item.id]?.[item.state as 'blocked' | 'pending'])
    .filter((text): text is string => text !== undefined);
  if (missing.length === 0) return { enabled: true, reason: null };
  return { enabled: false, reason: `A US number is not available yet: ${missing.join(' and ')}.` };
}
