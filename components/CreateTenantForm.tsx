'use client';

import { type FormEvent, useEffect, useId, useState } from 'react';
import { api, ApiError, failedTenantOf } from '@/lib/client/api';
import { focusFirstInvalid } from '@/lib/client/guide';
import { useAction, useLoad } from '@/lib/client/hooks';
import {
  buildCreateRequest,
  NO_UNLINKED_PROFILES,
  PROFILE_MODES,
  type ProfileMode,
  profileOptionLabel,
  suggestedFields,
  validateProfileChoice,
} from '@/lib/client/profile-link';
import { SETUP_PATH, usNumberOption } from '@/lib/client/setup';
import type { BillingMode, CreateTenantResponse, PlatformSetup, UnlinkedProfile, UnlinkedProfiles } from '@/lib/client/types';
import { type Errors, type TenantFields, validateTenant, validateUsNumber } from '@/lib/client/validate';
import { OneTimePassword } from './CopyBox';
import { Empty, ErrorNote, Loading } from './Feedback';
import { Section } from './Layout';
import { TenantStatusPill } from './Pill';
import { RollButton, RollLink } from './Roll';
import { TextField } from './TextField';

const CONFLICT_FIELD: Record<string, keyof TenantFields> = { name_taken: 'name', short_name_taken: 'shortName', email_taken: 'ownerEmail' };

const EMPTY: TenantFields = { name: '', shortName: '', ownerEmail: '' };

// Answers that mean the list the operator picked from is out of date.
const STALE_PROFILE_CODES = ['profile_linked', 'profile_not_found'];

export function CreateTenantForm() {
  const [fields, setFields] = useState<TenantFields>(EMPTY);
  const [inheritCompliance, setInheritCompliance] = useState(true);
  const [billing, setBilling] = useState<BillingMode>('organization');
  const [wantsNumber, setUsNumber] = useState(false);
  const [numberError, setNumberError] = useState<string | null>(null);
  const [mode, setMode] = useState<ProfileMode>('create');
  const [profileId, setProfileId] = useState('');
  const [profileError, setProfileError] = useState<string | null>(null);
  // Changing the key loads the profile list again.
  const [pickerKey, setPickerKey] = useState(0);
  const [errors, setErrors] = useState<Errors<keyof TenantFields>>({});
  const [created, setCreated] = useState<CreateTenantResponse | null>(null);
  const create = useAction();
  // The setup is read for the US number option only. When it cannot be read the option stays on.
  const setup = useLoad<PlatformSetup>('/api/operator/setup');
  const numberOption = usNumberOption(setup.data);
  const linking = mode === 'link';
  const usNumber = !linking && wantsNumber && numberOption.enabled;

  // A profile that was linked in the meantime, or is gone, makes the list stale: clear the choice and load the list again.
  useEffect(() => {
    if (create.error instanceof ApiError && create.error.code && STALE_PROFILE_CODES.includes(create.error.code)) {
      setProfileId('');
      setPickerKey((key) => key + 1);
    }
  }, [create.error]);

  const chooseMode = (next: ProfileMode) => {
    if (next === mode) return;
    setMode(next);
    setErrors({});
    setNumberError(null);
    setProfileError(null);
    create.clear();
  };

  const pick = (profile: UnlinkedProfile | undefined) => {
    setProfileId(profile?.id ?? '');
    setProfileError(null);
    if (profile) setFields((prev) => suggestedFields(profile, prev));
  };

  const set = (key: keyof TenantFields) => (value: string) => {
    setFields((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key]: undefined }));
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const found = validateTenant(fields);
    const numberProblem = linking ? null : validateUsNumber({ inheritCompliance, usNumber });
    const chosen = linking ? validateProfileChoice(profileId) : null;
    setErrors(found);
    setNumberError(numberProblem);
    setProfileError(chosen);
    if (Object.keys(found).length > 0 || numberProblem || chosen) return focusFirstInvalid(form);
    const body = buildCreateRequest({ mode, fields, inheritCompliance, billing, usNumber, existingProfileId: profileId });
    const result = await create.run(() => api<CreateTenantResponse>('/api/operator/tenants', { method: 'POST', body }));
    if (result.ok) setCreated(result.value);
  };

  const again = () => {
    setCreated(null);
    setFields(EMPTY);
    setErrors({});
    setUsNumber(false);
    setNumberError(null);
    setProfileId('');
    setProfileError(null);
    setPickerKey((key) => key + 1);
    create.clear();
  };

  if (created) return <CreatedResult result={created} onAnother={again} />;

  const conflict = create.error instanceof ApiError && create.error.code ? CONFLICT_FIELD[create.error.code] : undefined;
  const failedTenant = failedTenantOf(create.error);

  return (
    <Section id="create" title="Tenant details">
      <form className="form" noValidate onSubmit={submit} aria-busy={create.pending}>
        <fieldset>
          <legend>Sent profile</legend>
          <div className="options two">
            {PROFILE_MODES.map((option) => (
              <label key={option.mode} className="option">
                <input type="radio" name="profileMode" checked={mode === option.mode} disabled={create.pending} onChange={() => chooseMode(option.mode)} />
                <strong>{option.title}</strong>
                <span>{option.detail}</span>
              </label>
            ))}
          </div>
        </fieldset>

        {linking && <ProfilePicker key={pickerKey} value={profileId} error={profileError} onPick={pick} />}

        <TextField label="Business name" value={fields.name} onChange={set('name')} error={errors.name ?? (conflict === 'name' ? errorText(create.error) : undefined)} hint="Shown to the operator and in the tenant's portal. For example Maple Street Dental." maxLength={40} />
        <TextField
          label="Sender name"
          value={fields.shortName}
          onChange={set('shortName')}
          error={errors.shortName ?? (conflict === 'shortName' ? errorText(create.error) : undefined)}
          hint="The name recipients see on a text, 3 to 11 letters, numbers or spaces. For example MapleDental."
          maxLength={11}
        />
        <TextField
          label="Owner email"
          type="email"
          inputMode="email"
          autoComplete="off"
          value={fields.ownerEmail}
          onChange={set('ownerEmail')}
          error={errors.ownerEmail ?? (conflict === 'ownerEmail' ? errorText(create.error) : undefined)}
          hint="The first tenant user. A one time password is created for this address."
        />

        {!linking && (
          <>
          <fieldset>
            <legend>Brand and campaign registration</legend>
            <div className="options">
              <label className="option">
                <input type="radio" name="compliance" checked={inheritCompliance} disabled={usNumber} onChange={() => setInheritCompliance(true)} />
                <strong>Use the organization's registration</strong>
                <span>The tenant sends under the brand and campaign your organization already registered. No separate 10DLC registration is needed.</span>
              </label>
              <label className="option">
                <input type="radio" name="compliance" checked={!inheritCompliance} disabled={usNumber} onChange={() => setInheritCompliance(false)} />
                <strong>The tenant registers its own</strong>
                <span>The profile starts with no brand or campaign. Register them for this tenant before it sends to US numbers.</span>
              </label>
            </div>
            <p className="muted" style={{ marginTop: 10 }}>
              {usNumber
                ? "This choice is locked to the organization's registration while a US number is requested, because the number is registered under the organization's brand and campaign."
                : 'A sender is never inherited. Either way, the profile needs its own sender before it can text US numbers. Request a US number below to ask Sent for one when the profile is created.'}
            </p>
          </fieldset>

          <fieldset>
            <legend>Billing</legend>
            <div className="options">
              <label className="option">
                <input type="radio" name="billing" checked={billing === 'organization'} onChange={() => setBilling('organization')} />
                <strong>Bill the organization</strong>
                <span>Usage from this tenant is charged to your Sent account. You can pass the cost on yourself.</span>
              </label>
              <label className="option">
                <input type="radio" name="billing" checked={billing === 'profile'} onChange={() => setBilling('profile')} />
                <strong>Bill the tenant</strong>
                <span>The profile has its own billing and needs its own payment method in Sent.</span>
              </label>
            </div>
          </fieldset>

          <fieldset>
            <legend>US sender number</legend>
            <div className="options">
              <label className="option">
                <input
                  type="radio"
                  name="usNumber"
                  checked={!usNumber}
                  onChange={() => {
                    setUsNumber(false);
                    setNumberError(null);
                  }}
                />
                <strong>No number yet</strong>
                <span>The profile is created without a sender. Add one later in the Sent dashboard or with the Sent API.</span>
              </label>
              <label className="option">
                <input
                  type="radio"
                  name="usNumber"
                  checked={usNumber}
                  disabled={!numberOption.enabled}
                  onChange={() => {
                    setUsNumber(true);
                    setInheritCompliance(true);
                    setNumberError(null);
                  }}
                />
                <strong>Request a US number now</strong>
                <span>
                  Claims one real US number for this tenant from your Sent account. It uses the organization's brand and campaign and can cost money. Texts to US phones need it.
                </span>
              </label>
            </div>
            {numberOption.reason && (
              <p className="muted" style={{ marginTop: 10 }}>
                {numberOption.reason} The tenant can still be created without a number. <a href={SETUP_PATH}>Open Platform setup</a>
              </p>
            )}
            {numberError && (
              <p className="field-error" role="alert" style={{ marginTop: 10 }}>
                {numberError}
              </p>
            )}
          </fieldset>
          </>
        )}

        {create.error !== null && !conflict && (
          <div className="stack">
            <ErrorNote error={create.error} />
            {failedTenant && (
              <p className="muted">
                The tenant was saved as failed. <a href={`/operator/tenants/${failedTenant.id}`}>Open {failedTenant.name}</a> to retry when the cause is fixed.
              </p>
            )}
          </div>
        )}

        <div className="form-foot">
          <span className="muted" role="status">
            {create.pending ? (linking ? 'Linking the profile.' : 'Creating the sender profile. This can take a few seconds.') : ''}
          </span>
          <RollButton type="submit" className="btn-primary" text={linking ? 'Link profile and create tenant' : 'Create tenant'} disabled={create.pending} />
        </div>
      </form>
    </Section>
  );
}

function ProfilePicker({ value, error, onPick }: { value: string; error: string | null; onPick: (profile: UnlinkedProfile | undefined) => void }) {
  const id = useId();
  const list = useLoad<UnlinkedProfiles>('/api/operator/profiles');
  const profiles = list.data?.profiles ?? [];
  const placeholder = list.loading ? 'Loading profiles' : list.error ? 'Profiles could not be loaded' : profiles.length === 0 ? 'No profile to link' : 'Choose a profile';
  const describedBy = [`${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ');

  return (
    <div className="stack">
      <div className="field">
        <label htmlFor={id}>Existing Sent profile</label>
        <select
          id={id}
          value={value}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          aria-busy={list.loading}
          onChange={(event) => onPick(profiles.find((profile) => profile.id === event.target.value))}
        >
          <option value="">{placeholder}</option>
          {profiles.map((profile) => (
            <option key={profile.id} value={profile.id}>
              {profileOptionLabel(profile)}
            </option>
          ))}
        </select>
        <small id={`${id}-hint`}>Profiles of your organization that no tenant uses yet. Nothing is created or changed on Sent.</small>
        {error && (
          <p id={`${id}-error`} className="field-error" role="alert">
            {error}
          </p>
        )}
      </div>
      {list.loading && <Loading label="Loading your Sent profiles" />}
      {!list.loading && list.error !== null && (
        <div className="stack">
          <ErrorNote error={list.error} />
          <div className="head-actions">
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void list.reload()}>
              Try again
            </button>
          </div>
        </div>
      )}
      {!list.loading && list.error === null && profiles.length === 0 && (
        <Empty title="No profile to link">{NO_UNLINKED_PROFILES}</Empty>
      )}
    </div>
  );
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'The request failed.');

function CreatedResult({ result, onAnother }: { result: CreateTenantResponse; onAnother: () => void }) {
  const { tenant } = result;
  return (
    <Section id="created" title={tenant.profileOrigin === 'linked' ? `${tenant.name} was linked` : `${tenant.name} was created`}>
      <div className="stack">
        <div className="trow" style={{ gridTemplateColumns: 'auto minmax(0, 1fr)' }}>
          <TenantStatusPill status={tenant.status} />
          <span className="muted">{tenant.statusDetail}</span>
        </div>
        <h3 style={{ fontSize: 15, fontWeight: 500 }}>Owner password for {tenant.ownerEmail}</h3>
        <OneTimePassword email={tenant.ownerEmail} password={result.ownerPassword} />
        <p className="muted">The owner signs in at /tenant/login with the email above.</p>
        <p className="muted">
          {tenant.profileOrigin === 'linked'
            ? 'The existing Sent profile was linked. Nothing was created on Sent, and the profile keeps its own registration, billing and sender.'
            : tenant.usNumber
              ? 'A US number was requested from Sent. Its progress shows in the readiness checklist.'
              : 'No US number was requested.'}
        </p>
        <div className="head-actions">
          <RollLink className="btn-primary" text="Open tenant" href={`/operator/tenants/${tenant.id}`} />
          <RollButton className="btn-ghost" text="Create another" onClick={onAnother} />
        </div>
      </div>
    </Section>
  );
}
