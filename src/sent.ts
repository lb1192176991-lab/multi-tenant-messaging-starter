import { randomUUID } from 'node:crypto';
import SentDm from '@sentdm/sentdm';
import type { ChannelsState } from '@sentdm/sentdm/resources/channels/channels';
import type { SenderProfile } from '@sentdm/sentdm/resources/sender-profiles';
import type { Template, TemplateDefinition } from '@sentdm/sentdm/resources/templates';
import type { BillingMode } from '../lib/client/types';

export interface CreateProfileInput {
  name: string;
  shortName: string;
  inheritCompliance: boolean;
  // Asks Sent for a US 10DLC sender in the same call. It needs the inherited brand and campaign, and a profile that inherits
  // the campaign keeps one number. A sender is never inherited, so without this the profile has none.
  usNumber: boolean;
  billing: BillingMode;
  idempotencyKey: string;
}

export interface CreatedProfile {
  profileId: string;
  // False when Sent answered 202: something is still being provisioned.
  complete: boolean;
}

export interface SendTemplate {
  // The template name at Sent. Every variable the template declares needs a value in `parameters`.
  name: string;
  parameters: Record<string, string>;
}

interface SendBase {
  to: string;
  idempotencyKey: string;
}

// A send is free text or a template, never both.
export type SendInput = (SendBase & { text: string; template?: never }) | (SendBase & { template: SendTemplate; text?: never });

export interface SentTemplate {
  id: string;
  name: string;
  // As Sent writes it: PENDING, APPROVED, REJECTED and others.
  status: string;
  createdAt: string | null;
  // The body copy in Sent's form, with variables as {{0:variable}}. Null when Sent sent no definition.
  body: string | null;
  // The variables the body declares, with the index each one has in the body.
  variables: { id: number; name: string }[];
}

export interface CreateTemplateInput {
  name: string;
  definition: TemplateDefinition;
  idempotencyKey: string;
}

// A webhook of the organization, with the fields the platform setup check reads.
export interface OrganizationWebhook {
  url: string;
  eventTypes: string[];
  // Whether the organization's sender profiles also receive their own events through it.
  inheritable: boolean;
  active: boolean;
}

// A sender profile of the organization as the profile list shows it. Sent keeps no status on the profile itself, so `status`
// is the best state among its text senders. US is preferred over other countries when two states are equally good.
export interface OrganizationProfile {
  id: string;
  name: string;
  shortName: string | null;
  // ACTIVE, PROVISIONING, PENDING_REVIEW, ACTION_NEEDED or another market status as Sent writes it. NO_SENDER when the profile has no SMS market.
  status: string;
  // The status of its US SMS market, or null when it has none.
  usSender: string | null;
}

export const NO_SENDER = 'NO_SENDER';

export interface OrganizationApi {
  createProfile(input: CreateProfileInput): Promise<CreatedProfile>;
  // A profile that is already gone counts as deleted.
  deleteProfile(profileId: string): Promise<void>;
  getProfile(profileId: string): Promise<{ id: string; name: string | null } | null>;
  // Every sender profile of the organization, read only. Capped at MAX_LISTED_PROFILES.
  listProfiles(): Promise<OrganizationProfile[]>;
  // The three calls below are read only and carry no x-profile-id, so they describe the organization itself.
  me(): Promise<{ name: string | null }>;
  // The organization's own channels, including the brand and campaign of its US market.
  channels(): Promise<ChannelsState>;
  listWebhooks(): Promise<OrganizationWebhook[]>;
}

// Everything here is scoped to one profile. The profile id is bound when the object is created,
// so a caller cannot send a request for a profile without the x-profile-id header.
export interface ProfileApi {
  readonly profileId: string;
  // `body` is the rendered text when Sent reports it, which it does for a template send.
  send(input: SendInput): Promise<{ messageId: string; body: string | null }>;
  retrieveMessage(messageId: string): Promise<{ price: number | null }>;
  channels(): Promise<ChannelsState>;
  // Every template of this profile. Templates are per profile and are never inherited.
  listTemplates(): Promise<SentTemplate[]>;
  retrieveTemplate(id: string): Promise<SentTemplate>;
  // Creates a UTILITY template in en_US and submits it for review, so it starts PENDING.
  createTemplate(input: CreateTemplateInput): Promise<SentTemplate>;
}

export interface Sent {
  organization: OrganizationApi;
  forProfile(profileId: string): ProfileApi;
}

export const SANDBOX_PROFILE_PREFIX = 'sandbox-';

const TEMPLATE_PAGE_SIZE = 50;
const WEBHOOK_PAGE_SIZE = 50;
export const MAX_LISTED_WEBHOOKS = 200;
export const MAX_LISTED_TEMPLATES = 200;
export const MAX_LISTED_PROFILES = 1000;
const PROFILE_PAGE_SIZE = 50;

// Lower is better. A market that can send beats one Sent is still working on, which beats one that is stuck.
const marketRank = (status: string | null | undefined) =>
  status === 'ACTIVE' ? 0 : status === 'PROVISIONING' || status === 'PENDING_REVIEW' ? 1 : 2;

export function toOrganizationProfile(profile: SenderProfile): OrganizationProfile | null {
  if (!profile.id) return null;
  const markets = (profile.channels?.sms ?? []).filter((market) => typeof market.status === 'string');
  const isUs = (market: (typeof markets)[number]) => (market.country ?? '').toUpperCase() === 'US';
  const best = [...markets].sort((a, b) => marketRank(a.status) - marketRank(b.status) || Number(isUs(b)) - Number(isUs(a)))[0];
  const us = [...markets].filter(isUs).sort((a, b) => marketRank(a.status) - marketRank(b.status))[0];
  return { id: profile.id, name: profile.name ?? '', shortName: profile.short_name ?? null, status: best?.status ?? NO_SENDER, usSender: us?.status ?? null };
}

// The body of the first channel Sent builds the copy from. A multiChannel body is the one this app writes.
export function toSentTemplate(template: Template): SentTemplate {
  const body = template.definition?.body;
  const content = body?.multiChannel ?? body?.sms ?? body?.whatsapp ?? null;
  const declared = (content?.variables ?? []).filter((v) => typeof v.name === 'string' && v.name !== '');
  const variables =
    declared.length > 0
      ? declared.map((v, position) => ({ id: typeof v.id === 'number' ? v.id : position, name: v.name })).sort((a, b) => a.id - b.id)
      : (template.variables ?? []).map((name, position) => ({ id: position, name }));
  return {
    id: template.id ?? '',
    name: template.name ?? '',
    status: template.status ?? '',
    createdAt: template.created_at ?? null,
    body: typeof content?.template === 'string' ? content.template : null,
    variables,
  };
}

export function createSent(config: { sandbox: boolean }, client: SentDm = new SentDm({ timeout: 15_000 })): Sent {
  const { sandbox } = config;

  const organization: OrganizationApi = {
    async createProfile(input) {
      const { data: body, response } = await client.senderProfiles
        .create({
          name: input.name,
          short_name: input.shortName,
          // A sender is never inherited, only the brand, the campaign and the billing. Billing is sent only when the
          // organization pays: without it the profile pays first and the organization covers what its balance cannot.
          ...(input.inheritCompliance && { compliance: { brand: { inherit: true }, campaign: { inherit: true } } }),
          ...(input.usNumber && { channels: { sms: { country: 'US', number_type: 'TEN_DLC' } } }),
          ...(input.billing === 'organization' && { billing: { inherit: true } }),
          sandbox,
          'Idempotency-Key': input.idempotencyKey,
        })
        .withResponse();
      // Sent answers 201 when the profile is complete and 202 when something is still provisioning, and both carry the
      // profile id. The answer also holds a one time api_key. It is never read, stored or logged, because this app calls
      // Sent with the organization key and an x-profile-id header.
      const id = body.data?.id;
      if (id) return { profileId: id, complete: response.status === 201 };
      if (sandbox) return { profileId: `${SANDBOX_PROFILE_PREFIX}${randomUUID()}`, complete: true };
      throw new Error('Sent accepted the request without a profile id');
    },

    async deleteProfile(profileId) {
      if (sandbox && profileId.startsWith(SANDBOX_PROFILE_PREFIX)) return;
      try {
        await client.senderProfiles.delete(profileId);
      } catch (err) {
        if (!(err instanceof SentDm.NotFoundError)) throw err;
      }
    },

    async getProfile(profileId) {
      try {
        const profile = (await client.senderProfiles.retrieve(profileId)).data;
        return profile?.id ? { id: profile.id, name: profile.name ?? null } : null;
      } catch (err) {
        if (err instanceof SentDm.NotFoundError) return null;
        throw err;
      }
    },

    async listProfiles() {
      const found: OrganizationProfile[] = [];
      for await (const profile of client.senderProfiles.list({ page_size: PROFILE_PAGE_SIZE })) {
        const listed = toOrganizationProfile(profile);
        if (listed) found.push(listed);
        if (found.length >= MAX_LISTED_PROFILES) break;
      }
      return found;
    },

    async me() {
      const account = (await client.me.retrieve()).data;
      return { name: account?.name ?? null };
    },

    async channels() {
      return (await client.channels.list()).data ?? {};
    },

    async listWebhooks() {
      const found: OrganizationWebhook[] = [];
      for await (const webhook of client.webhooks.list({ page_size: WEBHOOK_PAGE_SIZE })) {
        if (webhook.endpoint_url) {
          found.push({
            url: webhook.endpoint_url,
            eventTypes: webhook.event_types ?? [],
            inheritable: webhook.is_inheritable === true,
            active: webhook.is_active !== false,
          });
        }
        if (found.length >= MAX_LISTED_WEBHOOKS) break;
      }
      return found;
    },
  };

  return {
    organization,
    forProfile(profileId) {
      const scope = { 'x-profile-id': profileId };
      return {
        profileId,
        async send(input) {
          const content = input.template ? { template: { name: input.template.name, parameters: input.template.parameters } } : { text: input.text };
          const response = await client.messages.send({ to: [input.to], ...content, sandbox, 'Idempotency-Key': input.idempotencyKey, ...scope });
          const recipient = response.data?.recipients?.[0];
          if (!recipient?.message_id) throw new Error('Sent accepted the request without a message id');
          return { messageId: recipient.message_id, body: recipient.body ?? null };
        },
        async retrieveMessage(messageId) {
          const response = await client.messages.retrieveStatus(messageId, scope);
          return { price: response.data?.price ?? null };
        },
        async channels() {
          return (await client.channels.list(scope)).data ?? {};
        },
        async listTemplates() {
          const found: SentTemplate[] = [];
          for await (const template of client.templates.list({ page_size: TEMPLATE_PAGE_SIZE, ...scope })) {
            found.push(toSentTemplate(template));
            if (found.length >= MAX_LISTED_TEMPLATES) break;
          }
          return found;
        },
        async retrieveTemplate(id) {
          const template = (await client.templates.retrieve(id, scope)).data;
          if (!template) throw new Error('Sent answered without a template');
          return toSentTemplate(template);
        },
        async createTemplate({ name, definition, idempotencyKey }) {
          const response = await client.templates.create({
            name,
            category: 'UTILITY',
            language: 'en_US',
            submit_for_review: true,
            definition,
            'Idempotency-Key': idempotencyKey,
            ...scope,
          });
          const created = response.data;
          if (!created?.id) throw new Error('Sent accepted the template without an id');
          return toSentTemplate(created);
        },
      };
    },
  };
}
