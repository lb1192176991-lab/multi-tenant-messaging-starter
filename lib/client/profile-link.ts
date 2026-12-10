import type { BillingMode, CreateTenantRequest, ProfileOrigin, UnlinkedProfile } from './types';
import type { TenantFields } from './validate';

// The two ways to give a tenant a Sent profile: make a new one, or link one the organization already has.
export type ProfileMode = 'create' | 'link';

export const PROFILE_MODES: readonly { mode: ProfileMode; title: string; detail: string }[] = [
  {
    mode: 'create',
    title: 'Create a new Sent profile',
    detail: 'The platform creates the sender profile for this tenant. Choose its registration, billing and whether to request a US number.',
  },
  {
    mode: 'link',
    title: 'Link an existing Sent profile',
    detail: 'Use a profile your organization already has on Sent, for a customer that is already set up there. It keeps its own registration, billing and sender.',
  },
];

export const CHOOSE_PROFILE = 'Choose the Sent profile to link.';

export function validateProfileChoice(profileId: string): string | null {
  return profileId.trim() === '' ? CHOOSE_PROFILE : null;
}

export interface CreateChoices {
  mode: ProfileMode;
  fields: TenantFields;
  inheritCompliance: boolean;
  billing: BillingMode;
  usNumber: boolean;
  existingProfileId: string;
}

// A linked profile is already configured, so the request carries none of the three options of a new one. The API refuses them with a 400.
export function buildCreateRequest(choices: CreateChoices): CreateTenantRequest {
  const identity = { name: choices.fields.name.trim(), shortName: choices.fields.shortName.trim(), ownerEmail: choices.fields.ownerEmail.trim() };
  if (choices.mode === 'link') return { ...identity, existingProfileId: choices.existingProfileId.trim() };
  return { ...identity, inheritCompliance: choices.inheritCompliance, usNumber: choices.usNumber, billing: choices.billing };
}

const STATUS_WORDS: Record<string, string> = {
  ACTIVE: 'sender active',
  PROVISIONING: 'sender provisioning',
  PENDING_REVIEW: 'sender in review',
  ACTION_NEEDED: 'sender needs action',
  INACTIVE: 'sender inactive',
  NO_SENDER: 'no sender',
};

// The status as plain words. A status this app does not know is shown as Sent wrote it.
export const describeProfileStatus = (status: string): string => STATUS_WORDS[status] ?? status.toLowerCase().replaceAll('_', ' ');

// The text of one option of the profile select: the name, the sender name when it differs, and the state.
export function profileOptionLabel(profile: UnlinkedProfile): string {
  const name = profile.name.trim() === '' ? profile.id : profile.name.trim();
  const short = profile.shortName && profile.shortName !== name ? ` (${profile.shortName})` : '';
  return `${name}${short}, ${describeProfileStatus(profile.status)}`;
}

// A name and a sender name to offer when a profile is picked, only for fields the operator left empty. The sender name must pass the
// same rule as the form, so a profile short name with other characters is left out.
export function suggestedFields(profile: UnlinkedProfile, current: TenantFields): TenantFields {
  const short = (profile.shortName ?? '').trim();
  const usable = /^[A-Za-z0-9 ]{3,11}$/.test(short) && /[A-Za-z]/.test(short);
  return {
    ...current,
    name: current.name.trim() === '' ? profile.name.trim().slice(0, 40) : current.name,
    shortName: current.shortName.trim() === '' && usable ? short : current.shortName,
  };
}

export const originLabel = (origin: ProfileOrigin): string => (origin === 'linked' ? 'Linked profile' : 'Created profile');

export const originDetail = (origin: ProfileOrigin): string =>
  origin === 'linked'
    ? 'This tenant uses a profile that already existed on Sent. Its registration, billing and sender are managed there.'
    : 'The platform created this profile on Sent.';

// What the delete dialog says. A linked profile is never deleted at Sent, so the text has to say that plainly.
export function deleteWarning(origin: ProfileOrigin, name: string): string {
  const owned = 'its users, contacts and messages';
  if (origin === 'linked') {
    return `This removes ${name} from this platform: ${owned}. Its sessions end at once. The Sent profile stays on Sent and is not deleted. This cannot be undone here.`;
  }
  return `This deletes the Sent profile first. If that succeeds, ${name} and everything it owns is removed here: ${owned}. Its sessions end at once. This cannot be undone.`;
}

export const deleteLabel = (origin: ProfileOrigin): string => (origin === 'linked' ? 'Unlink and delete tenant' : 'Delete tenant');

export const NO_UNLINKED_PROFILES = 'Every profile of your organization is already linked to a tenant, or the organization has none. Create a new profile instead, or add one in the Sent dashboard first.';
