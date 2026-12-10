import type { ChannelsState } from '@sentdm/sentdm/resources/channels/channels';
import type { ChannelMarket } from '@sentdm/sentdm/resources/channels/markets';
import type { ChecklistItem, Readiness, SenderSummary, TemplateView } from '../lib/client/types';
import type { Config } from './config';
import type { Sent } from './sent';
import type { TenantRow } from './store';
import type { TemplateService } from './templates';

export const READINESS_TTL_MS = 60_000;

export interface ReadinessOptions {
  homeCountry: string;
  inheritCompliance: boolean;
  now: Date;
  // The templates a tenant can see, or null when Sent could not be asked.
  templates: readonly Pick<TemplateView, 'status'>[] | null;
}

const upper = (value: string | null | undefined) => (value ?? '').toUpperCase();
const isTenDlc = (market: ChannelMarket) => ['TEN_DLC', '10DLC'].includes(upper(market.number_type));

// A plain local number in the US or Canada cannot send to US phones, so it does not count as a sender there.
const canSendFrom = (market: ChannelMarket) => {
  const country = upper(market.country);
  if (upper(market.number_type) === 'LOCAL' && (country === 'US' || country === 'CA')) return false;
  if (market.status !== 'ACTIVE') return false;
  const numbers = market.numbers ?? [];
  return numbers.length === 0 || numbers.some((n) => n.status === 'ACTIVE');
};

// What Sent is still working on for a market: its own status, or a number it still owes while the market reads ACTIVE.
const waitingOn = (market: ChannelMarket): string | null => {
  if (market.status === 'PROVISIONING' || market.status === 'PENDING_REVIEW') return market.status;
  return market.status === 'ACTIVE' && (market.numbers ?? []).some((n) => n.status === 'PROVISIONING') ? 'PROVISIONING' : null;
};

const rank = (market: ChannelMarket) => (canSendFrom(market) ? 0 : waitingOn(market) ? 1 : 2);

const SENDER_FIX =
  'Add a sender to this profile with POST /v3/channels/sms and the x-profile-id header, or in the Sent dashboard. Until then a text to a US number fails with DELIVERY_003.';

function senderItem(home: string, market: ChannelMarket | undefined): ChecklistItem {
  const title = 'Sender';
  if (!market) {
    return { id: 'sender', title, state: 'blocked', detail: `This profile has no sender for ${home}.`, fix: SENDER_FIX, code: 'DELIVERY_003' };
  }
  const type = market.number_type ?? 'unknown type';
  if (canSendFrom(market)) {
    return { id: 'sender', title, state: 'done', detail: `A ${type} sender is active for ${home}.` };
  }
  if (upper(market.number_type) === 'LOCAL' && (home === 'US' || home === 'CA')) {
    return {
      id: 'sender',
      title,
      state: 'blocked',
      detail: `A local number cannot send to ${home} phones.`,
      fix: 'Add a TEN_DLC sender, the US business texting registration, to this profile.',
      code: 'DELIVERY_003',
    };
  }
  const waiting = waitingOn(market);
  if (waiting) {
    const wait = isTenDlc(market) ? ' A US 10DLC registration takes 1 to 7 business days.' : '';
    return { id: 'sender', title, state: 'pending', detail: `The ${type} sender for ${home} is not active yet (${waiting}).${wait}`, fix: 'No action is needed until Sent finishes. Check again later.' };
  }
  const why = market.reason ? ` ${market.reason}` : '';
  return {
    id: 'sender',
    title,
    state: 'blocked',
    detail: `The ${type} sender for ${home} cannot send (${market.status ?? 'unknown status'}).${why}`,
    fix: 'Open Channels in the Sent dashboard and fix the item Sent names for this market.',
    ...(market.reason_code && { code: market.reason_code }),
  };
}

function registrationItem(home: string, market: ChannelMarket | undefined, inherit: boolean): ChecklistItem {
  const title = 'Registration';
  if (inherit) {
    return { id: 'registration', title, state: 'done', detail: "This profile uses the organization's brand and campaign." };
  }
  if (!market) {
    return { id: 'registration', title, state: 'pending', detail: `Registration starts once this profile has a sender for ${home}.` };
  }
  if (!isTenDlc(market)) {
    return { id: 'registration', title, state: 'done', detail: `The ${market.number_type ?? 'sender'} market for ${home} does not register a brand and campaign.` };
  }
  const campaigns = market.compliance?.campaigns ?? [];
  const own = campaigns.find((c) => c.inherit !== true);
  if (market.compliance?.campaign?.inherit === true || (campaigns.length > 0 && !own)) {
    return { id: 'registration', title, state: 'done', detail: "The market runs on the organization's campaign." };
  }
  const status = upper(typeof own?.status === 'string' ? own.status : market.status);
  if (status === 'ACTIVE') return { id: 'registration', title, state: 'done', detail: 'The brand and campaign are registered.' };
  if (!own) {
    return {
      id: 'registration',
      title,
      state: 'pending',
      detail: 'No campaign is registered for this market yet.',
      fix: 'Add a campaign with POST /v3/channels/sms/US/TEN_DLC/campaigns and the x-profile-id header.',
    };
  }
  if (status === 'ACTION_NEEDED' || status === 'DECLINED' || status === 'INACTIVE') {
    return {
      id: 'registration',
      title,
      state: 'blocked',
      detail: `The registration needs a change (${status}).${market.reason ? ` ${market.reason}` : ''}`,
      fix: 'Correct the brand or campaign in the Sent dashboard and resubmit it.',
      ...(market.reason_code && { code: market.reason_code }),
    };
  }
  return { id: 'registration', title, state: 'pending', detail: `The registration is under review (${status || 'PENDING_REVIEW'}). A US 10DLC registration takes 1 to 7 business days.` };
}

function repliesItem(state: ChannelsState): ChecklistItem {
  const title = 'Replies';
  const twoWay = (state.sms ?? []).some((m) => upper(m.number_type) !== 'ALPHANUMERIC' && canSendFrom(m));
  if (twoWay) return { id: 'replies', title, state: 'done', detail: 'A number that can receive replies is active.' };
  if (state.whatsapp?.status === 'ACTIVE') return { id: 'replies', title, state: 'done', detail: 'WhatsApp is active, so customers can reply.' };
  if (state.rcs?.status === 'ACTIVE') return { id: 'replies', title, state: 'done', detail: 'RCS is active, so customers can reply.' };
  return {
    id: 'replies',
    title,
    state: 'pending',
    detail: 'Customers cannot reply to this profile yet. An alphanumeric sender sends one way.',
    fix: 'Add a number that can receive texts, or connect WhatsApp or RCS, to this profile.',
  };
}

const TEMPLATES_BLOCKED = 'Free text is blocked outside an open conversation, so the first message to a customer must use an approved template.';

// Whether the profile has a template it can start a conversation with. It never changes canSendHome or the tenant status.
function templatesItem(templates: ReadinessOptions['templates']): ChecklistItem {
  const title = 'Templates';
  if (templates === null) {
    return {
      id: 'templates',
      title,
      state: 'pending',
      detail: 'Could not read templates from Sent. This does not stop sending.',
      fix: 'Check again in a moment, or open the Templates page.',
    };
  }
  const approved = templates.filter((t) => t.status === 'APPROVED').length;
  if (approved > 0) {
    return { id: 'templates', title, state: 'done', detail: `${approved} approved ${approved === 1 ? 'template is' : 'templates are'} ready to start a conversation.` };
  }
  const pending = templates.filter((t) => t.status === 'PENDING').length;
  if (pending > 0) {
    return {
      id: 'templates',
      title,
      state: 'pending',
      detail: `${pending} ${pending === 1 ? 'template is' : 'templates are'} waiting for review. Sent decides approval and it can take time.`,
      fix: 'No action is needed until the review finishes. Check again later.',
    };
  }
  return {
    id: 'templates',
    title,
    state: 'blocked',
    detail: templates.length === 0 ? `This profile has no template. ${TEMPLATES_BLOCKED}` : `No template is approved. ${TEMPLATES_BLOCKED}`,
    fix: 'Create a template on the Templates page and wait for its review.',
    code: 'CONVERSATION_TEMPLATE_REQUIRED',
  };
}

const otherCountries = (): ChecklistItem => ({
  id: 'other_countries',
  title: 'Other countries',
  state: 'done',
  detail: 'Texts to countries where Sent runs a shared route work without a sender of your own. The US is not one of them. This item never blocks sending.',
});

export function computeReadiness(state: ChannelsState, options: ReadinessOptions): Readiness {
  const home = upper(options.homeCountry);
  const sms = state.sms ?? [];
  const market = sms.filter((m) => upper(m.country) === home).sort((a, b) => rank(a) - rank(b))[0];
  const sender = senderItem(home, market);
  const replies = repliesItem(state);
  const senders: SenderSummary[] = sms.map((m) => ({
    country: upper(m.country),
    numberType: m.number_type ?? '',
    status: m.status ?? '',
    numbers: m.numbers?.length ?? 0,
  }));
  return {
    checkedAt: options.now.toISOString(),
    canSendHome: sender.state === 'done',
    canReceiveReplies: replies.state === 'done',
    senders,
    items: [
      { id: 'profile', title: 'Profile', state: 'done', detail: 'The sender profile exists at Sent.' },
      sender,
      registrationItem(home, market, options.inheritCompliance),
      replies,
      templatesItem(options.templates),
      otherCountries(),
    ],
  };
}

// Sandbox answers are sample data, so the channels and templates calls are not made. The sample says so.
export function sampleReadiness(options: Omit<ReadinessOptions, 'templates'>): Readiness {
  const home = upper(options.homeCountry);
  const base = computeReadiness({ sms: [] }, { ...options, templates: null });
  const items = base.items.map((item) => {
    if (item.id === 'profile') {
      return { ...item, detail: `Sample data: in sandbox mode the profile is local to this app and nothing exists at Sent for ${home}.` };
    }
    if (item.id === 'sender') {
      return { ...item, detail: `Sample data: sandbox mode does not read real channels. ${item.detail}`, fix: `${SENDER_FIX} Sandbox sends still work, nothing is delivered.` };
    }
    if (item.id === 'templates') {
      return { ...item, detail: 'Sample data: sandbox mode does not read or create templates. Free text sends still work, and nothing is delivered.', fix: 'Turn sandbox mode off to create and use real templates.' };
    }
    return item;
  });
  return { ...base, items };
}

export interface ReadinessService {
  // Reads the cached value (up to 60 seconds old) unless force is set.
  get(tenant: TenantRow, options?: { force?: boolean }): Promise<Readiness>;
  cached(tenant: TenantRow): Readiness | null;
  forget(profileId: string): void;
}

export interface ReadinessDeps {
  sent: Sent;
  templates: TemplateService;
  config: Pick<Config, 'homeCountry' | 'sandbox'>;
  now: () => number;
}

export function createReadinessService(deps: ReadinessDeps): ReadinessService {
  const { sent, templates, config, now } = deps;
  const cache = new Map<string, { value: Readiness; at: number; inherit: boolean }>();
  const inflight = new Map<string, Promise<Readiness>>();
  const fresh = (entry: { at: number }) => now() - entry.at < READINESS_TTL_MS;

  // Reading the templates is best effort. A failure shows on its own item and never fails the checklist.
  const readTemplates = async (profileId: string) => {
    try {
      return await templates.list(profileId);
    } catch {
      return null;
    }
  };

  async function load(tenant: TenantRow, profileId: string): Promise<Readiness> {
    const base = { homeCountry: config.homeCountry, inheritCompliance: tenant.inheritCompliance, now: new Date(now()) };
    const value = config.sandbox
      ? sampleReadiness(base)
      : computeReadiness(await sent.forProfile(profileId).channels(), { ...base, templates: await readTemplates(profileId) });
    cache.set(profileId, { value, at: now(), inherit: tenant.inheritCompliance });
    return value;
  }

  return {
    async get(tenant, options = {}) {
      const profileId = tenant.profileId;
      if (!profileId) throw new Error('The tenant has no Sent profile yet');
      const hit = cache.get(profileId);
      if (!options.force && hit && fresh(hit)) return hit.value;
      const pending = inflight.get(profileId);
      if (pending && !options.force) return pending;
      if (options.force) templates.forget(profileId);
      const run = load(tenant, profileId).finally(() => {
        if (inflight.get(profileId) === run) inflight.delete(profileId);
      });
      inflight.set(profileId, run);
      return run;
    },
    cached(tenant) {
      const hit = tenant.profileId ? cache.get(tenant.profileId) : undefined;
      return hit && fresh(hit) ? hit.value : null;
    },
    forget(profileId) {
      cache.delete(profileId);
      inflight.delete(profileId);
      templates.forget(profileId);
    },
  };
}
