import type { ChannelsState } from '@sentdm/sentdm/resources/channels/channels';
import type { ChannelMarket } from '@sentdm/sentdm/resources/channels/markets';
import type { PlatformSetup, PlatformSetupId, PlatformSetupItem } from '../lib/client/types';
import type { Config } from './config';
import { errorMessage } from './errors';
import type { OrganizationWebhook, Sent } from './sent';

export const PLATFORM_SETUP_TTL_MS = 60_000;
export const WEBHOOK_PATH = '/webhooks/sent';
export const UNREADABLE = 'Could not read this from Sent.';

// The answer of one Sent call, or the fact that it failed.
export type Read<T> = { ok: true; value: T } | { ok: false };

export interface PlatformInput {
  sandbox: boolean;
  webhookSecretSet: boolean;
  // The full address the webhook must have, ending in /webhooks/sent.
  webhookUrl: string;
  me: Read<{ name: string | null }>;
  channels: Read<ChannelsState>;
  webhooks: Read<OrganizationWebhook[]>;
}

export const webhookUrlFor = (base: string) => `${base.replace(/\/+$/, '')}${WEBHOOK_PATH}`;

const upper = (value: string | null | undefined) => (value ?? '').toUpperCase();
const hasContent = (value: unknown): boolean => typeof value === 'object' && value !== null && Object.keys(value).length > 0;

const SETUP_COMMAND = (url: string, force = false) => `npm run setup:webhook -- ${url}${force ? ' --force' : ''}`;
const SECRET_SETTING = 'SENT_DM_WEBHOOK_SECRET=<the secret printed by the setup script>';

const BRAND_FIX = 'Register the organization brand in the Sent dashboard. Tenants that inherit the organization registration need it.';
const CAMPAIGN_FIX =
  'A tenant that must reach US phones needs a registered campaign. Register one for the organization in the Sent dashboard or with POST /v3/channels/sms. Review takes 1 to 7 business days. Until then tenants can be created without a US number, but US texts fail with DELIVERY_003.';
const WAIT_FIX = 'No action is needed until Sent finishes. Check again later.';

// Compares addresses without caring about case in the host, a trailing slash or a default port.
function sameAddress(a: string, b: string): boolean {
  const normal = (value: string) => {
    try {
      const url = new URL(value.trim());
      return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    } catch {
      return value.trim().replace(/\/+$/, '');
    }
  };
  return normal(a) === normal(b);
}

// The US markets with a brand or a campaign are the ones Sent calls TEN_DLC. Any US market is read so a differently named type still counts.
const usMarkets = (state: ChannelsState): ChannelMarket[] => (state.sms ?? []).filter((market) => upper(market.country) === 'US');

const unread = (id: PlatformSetupId, title: string): PlatformSetupItem => ({ id, title, state: 'pending', detail: UNREADABLE });

function keyItem(me: PlatformInput['me']): PlatformSetupItem {
  const title = 'Organization key';
  if (!me.ok) return unread('key', title);
  const name = me.value.name;
  return { id: 'key', title, state: 'done', detail: name ? `The organization key works. Organization: ${name}.` : 'The organization key works.' };
}

function brandItem(markets: ChannelMarket[] | null): PlatformSetupItem {
  const title = 'Organization brand';
  if (markets === null) return unread('brand', title);
  if (markets.some((market) => hasContent(market.compliance?.brand))) {
    return { id: 'brand', title, state: 'done', detail: 'The organization has a brand on its US market. Tenants can inherit it.' };
  }
  return {
    id: 'brand',
    title,
    state: 'blocked',
    detail: markets.length === 0 ? 'The organization has no US market, so it has no brand to inherit.' : 'The organization has no brand on its US market, so there is none to inherit.',
    fix: BRAND_FIX,
  };
}

// The campaigns a market reports: the list when it has entries, else the single campaign.
function campaignsOf(markets: ChannelMarket[]): Record<string, unknown>[] {
  const listed = markets.flatMap((market) => market.compliance?.campaigns ?? []).filter(hasContent);
  if (listed.length > 0) return listed;
  return markets.flatMap((market) => (hasContent(market.compliance?.campaign) ? [market.compliance?.campaign as Record<string, unknown>] : []));
}

const statusOf = (campaign: Record<string, unknown>) => upper(typeof campaign.status === 'string' ? campaign.status : '');
const REJECTED = ['ACTION_NEEDED', 'DECLINED', 'INACTIVE'];

function campaignItem(markets: ChannelMarket[] | null): PlatformSetupItem {
  const title = 'Organization campaign';
  if (markets === null) return unread('campaign', title);
  const campaigns = campaignsOf(markets);
  if (campaigns.length === 0) {
    return { id: 'campaign', title, state: 'blocked', detail: 'The organization has no campaign on its US market.', fix: CAMPAIGN_FIX };
  }
  const statuses = campaigns.map(statusOf).filter((status) => status !== '');
  if (statuses.length === 0) {
    return { id: 'campaign', title, state: 'done', detail: 'The organization has a campaign on its US market. Sent did not report its status.' };
  }
  if (statuses.includes('ACTIVE')) return { id: 'campaign', title, state: 'done', detail: 'The organization campaign is ACTIVE.' };
  const waiting = statuses.find((status) => !REJECTED.includes(status));
  if (waiting) {
    return {
      id: 'campaign',
      title,
      state: 'pending',
      detail: `The organization campaign is being registered (${waiting}). A US 10DLC registration takes 1 to 7 business days. Tenants can be created without a US number meanwhile.`,
      fix: WAIT_FIX,
    };
  }
  return {
    id: 'campaign',
    title,
    state: 'blocked',
    detail: `The organization campaign cannot send (${statuses[0]}).`,
    fix: 'Open Channels in the Sent dashboard, correct the campaign and submit it again.',
  };
}

// Whether a market holds a number that can send now. A plain local number does not reach US phones.
const activeNumber = (market: ChannelMarket) => {
  if (upper(market.number_type) === 'LOCAL') return false;
  const numbers = market.numbers ?? [];
  return numbers.length === 0 ? market.status === 'ACTIVE' : numbers.some((number) => number.status === 'ACTIVE');
};

function usNumberItem(markets: ChannelMarket[] | null): PlatformSetupItem {
  const title = 'Organization US sender';
  if (markets === null) return unread('us_number', title);
  const active = markets.find(activeNumber);
  if (active) {
    return {
      id: 'us_number',
      title,
      state: 'done',
      detail: `The organization has an active US sender (${active.number_type ?? 'unknown type'}). This is for information: a tenant never inherits a sender, so each tenant still needs its own.`,
    };
  }
  const provisioning = markets.some((market) => (market.numbers ?? []).some((number) => number.status === 'PROVISIONING'));
  return {
    id: 'us_number',
    title,
    state: 'pending',
    detail: `The organization has no active US sender${provisioning ? ' yet, one is being provisioned' : ''}. This is for information and blocks nothing: a tenant never inherits a sender, so each tenant needs its own.`,
  };
}

const EVENT = /^(?:\*|message(?:\..+)?)$/i;

function webhookItem(webhooks: PlatformInput['webhooks'], url: string): PlatformSetupItem {
  const title = 'Webhook';
  if (!webhooks.ok) return unread('webhook', title);
  const matching = webhooks.value.filter((webhook) => sameAddress(webhook.url, url));
  const receivesMessages = (webhook: OrganizationWebhook) => webhook.eventTypes.some((type) => EVENT.test(type));
  if (matching.length === 0) {
    return {
      id: 'webhook',
      title,
      state: 'blocked',
      detail: `Sent has no webhook for ${url}, so message status never reaches this app.`,
      fix: `Run ${SETUP_COMMAND(url)}. It registers the webhook and prints its signing secret once.`,
    };
  }
  if (matching.some((webhook) => webhook.active && receivesMessages(webhook) && webhook.inheritable)) {
    return { id: 'webhook', title, state: 'done', detail: `A webhook for ${url} receives message events and is inherited by every tenant profile.` };
  }
  const best = matching.find((webhook) => webhook.active && receivesMessages(webhook)) ?? matching[0];
  const replace = `Run ${SETUP_COMMAND(url, true)}. It replaces the webhook and prints a new signing secret once.`;
  if (best && !best.active) {
    return { id: 'webhook', title, state: 'blocked', detail: `The webhook for ${url} exists but is switched off.`, fix: `Switch it on in the Sent dashboard, or run ${SETUP_COMMAND(url, true)} to replace it. A replacement prints a new signing secret once.` };
  }
  if (best && !receivesMessages(best)) {
    return { id: 'webhook', title, state: 'blocked', detail: `The webhook for ${url} does not receive message events.`, fix: replace };
  }
  return {
    id: 'webhook',
    title,
    state: 'blocked',
    detail: `The webhook for ${url} is not inheritable, so tenant profiles do not send their events through it.`,
    fix: replace,
  };
}

function secretItem(set: boolean): PlatformSetupItem {
  const title = 'Webhook secret';
  if (set) return { id: 'webhook_secret', title, state: 'done', detail: 'SENT_DM_WEBHOOK_SECRET is set, so signed webhooks are accepted.' };
  return {
    id: 'webhook_secret',
    title,
    state: 'blocked',
    detail: 'SENT_DM_WEBHOOK_SECRET is not set, so every webhook is refused and message status never arrives.',
    fix: 'Put the secret printed by the setup script into the environment, then restart or redeploy the app.',
  };
}

function sandboxItem(sandbox: boolean): PlatformSetupItem {
  const title = 'Live mode';
  if (!sandbox) return { id: 'sandbox', title, state: 'done', detail: 'Sandbox mode is off. Messages are delivered.' };
  return { id: 'sandbox', title, state: 'pending', detail: 'Nothing is delivered in sandbox mode.', fix: 'Set SENT_SANDBOX=false and restart or redeploy the app when the other items are done.' };
}

// The items that stop an operator from creating tenants that work. A missing campaign is not one of them.
const BLOCKS_TENANTS: PlatformSetupId[] = ['key', 'brand', 'webhook', 'webhook_secret'];

export function computePlatformSetup(input: PlatformInput, now: Date): PlatformSetup {
  const base = { checkedAt: now.toISOString(), sandbox: input.sandbox, webhookAddress: input.webhookUrl };
  if (input.sandbox) {
    return {
      ...base,
      organizationName: null,
      canCreateTenants: true,
      canRegisterUsNumbers: true,
      items: [sandboxItem(true)],
      unread: [],
      commands: [],
      note: 'Sandbox mode is on, so nothing was read from Sent and every answer would be sample data. Set SENT_SANDBOX=false to check the organization.',
    };
  }

  const markets = input.channels.ok ? usMarkets(input.channels.value) : null;
  const items = [
    keyItem(input.me),
    brandItem(markets),
    campaignItem(markets),
    usNumberItem(markets),
    webhookItem(input.webhooks, input.webhookUrl),
    secretItem(input.webhookSecretSet),
    sandboxItem(false),
  ];
  const find = (id: PlatformSetupId) => items.find((item) => item.id === id) as PlatformSetupItem;
  const webhook = find('webhook');
  const commands: string[] = [];
  if (webhook.state === 'blocked') commands.push(SETUP_COMMAND(input.webhookUrl, webhook.fix?.includes('--force') === true));
  if (find('webhook_secret').state === 'blocked') commands.push(SECRET_SETTING);

  return {
    ...base,
    organizationName: input.me.ok ? input.me.value.name : null,
    canCreateTenants: BLOCKS_TENANTS.every((id) => find(id).state !== 'blocked'),
    canRegisterUsNumbers: find('brand').state === 'done' && find('campaign').state === 'done',
    items,
    unread: items.filter((item) => item.detail === UNREADABLE).map((item) => item.id),
    commands,
  };
}

export interface PlatformSetupService {
  // Reads the cached value (up to 60 seconds old, for the same webhook address) unless force is set.
  get(webhookUrl: string, options?: { force?: boolean }): Promise<PlatformSetup>;
}

export interface PlatformSetupDeps {
  sent: Sent;
  config: Pick<Config, 'sandbox' | 'webhookSecret'>;
  now: () => number;
}

export function createPlatformSetupService(deps: PlatformSetupDeps): PlatformSetupService {
  const { sent, config, now } = deps;
  let cached: { value: PlatformSetup; at: number; url: string } | null = null;

  // Every call is best effort. A failure is logged and turns only its own items into pending.
  const attempt = async <T>(what: string, work: () => Promise<T>): Promise<Read<T>> => {
    try {
      return { ok: true, value: await work() };
    } catch (err) {
      console.error(`Platform setup could not read ${what} from Sent: ${errorMessage(err)}`);
      return { ok: false };
    }
  };

  async function load(webhookUrl: string): Promise<PlatformSetup> {
    const common = { sandbox: config.sandbox, webhookSecretSet: config.webhookSecret !== '', webhookUrl };
    if (config.sandbox) {
      return computePlatformSetup({ ...common, me: { ok: false }, channels: { ok: false }, webhooks: { ok: false } }, new Date(now()));
    }
    const [me, channels, webhooks] = await Promise.all([
      attempt('the organization', () => sent.organization.me()),
      attempt('the organization channels', () => sent.organization.channels()),
      attempt('the webhooks', () => sent.organization.listWebhooks()),
    ]);
    return computePlatformSetup({ ...common, me, channels, webhooks }, new Date(now()));
  }

  return {
    async get(webhookUrl, options = {}) {
      if (!options.force && cached && cached.url === webhookUrl && now() - cached.at < PLATFORM_SETUP_TTL_MS) return cached.value;
      const value = await load(webhookUrl);
      cached = { value, at: now(), url: webhookUrl };
      return value;
    },
  };
}
