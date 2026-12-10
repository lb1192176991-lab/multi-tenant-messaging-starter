import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, mock, test } from 'node:test';
import type { ChannelsState } from '@sentdm/sentdm/resources/channels/channels';
import type { PlatformSetupId } from '../lib/client/types';
import { computePlatformSetup, createPlatformSetupService, PLATFORM_SETUP_TTL_MS, type PlatformInput, UNREADABLE, webhookUrlFor } from '../src/platform';
import type { OrganizationWebhook } from '../src/sent';
import { FakeSent, readyOrganizationChannels, sentError, START, usMarket } from './helpers';

const ADDRESS = 'https://app.example.com/webhooks/sent';
const NOW = new Date(START);

const hook = (over: Partial<OrganizationWebhook> = {}): OrganizationWebhook => ({ url: ADDRESS, eventTypes: ['message'], inheritable: true, active: true, ...over });

const BRAND = { legal_name: 'Northwind Messaging LLC', inherit: false };
const market = (compliance: Record<string, unknown> | null, over: Record<string, unknown> = {}) => usMarket({ compliance, ...over });
const withCampaigns = (campaigns: Record<string, unknown>[]): ChannelsState => ({ sms: [market({ brand: BRAND, campaign: campaigns[0] ?? null, campaigns })] });

// The state the organization of the live run had: a brand, no campaign, one active TEN_DLC number.
const LIVE_SHAPE: ChannelsState = {
  customer_id: 'org-1',
  sms: [
    {
      country: 'US',
      number_type: 'TEN_DLC',
      status: 'ACTIVE',
      numbers: [{ sender_value: '+15550100001', status: 'ACTIVE' }],
      compliance: { brand: BRAND, campaign: null, campaigns: [] },
    },
  ],
};

const ready = (over: Partial<PlatformInput> = {}): PlatformInput => ({
  sandbox: false,
  webhookSecretSet: true,
  webhookUrl: ADDRESS,
  me: { ok: true, value: { name: 'Northwind Messaging' } },
  channels: { ok: true, value: readyOrganizationChannels() },
  webhooks: { ok: true, value: [hook()] },
  ...over,
});

const compute = (over: Partial<PlatformInput> = {}) => computePlatformSetup(ready(over), NOW);
const item = (id: PlatformSetupId, over: Partial<PlatformInput> = {}) => {
  const found = compute(over).items.find((i) => i.id === id);
  assert.ok(found, `item ${id}`);
  return found;
};
const channels = (value: ChannelsState): Partial<PlatformInput> => ({ channels: { ok: true, value } });
const hooks = (...value: OrganizationWebhook[]): Partial<PlatformInput> => ({ webhooks: { ok: true, value } });

describe('the checklist', () => {
  test('has the seven items in a fixed order', () => {
    assert.deepEqual(
      compute().items.map((i) => i.id),
      ['key', 'brand', 'campaign', 'us_number', 'webhook', 'webhook_secret', 'sandbox'],
    );
  });

  test('a fully set up organization has every item done', () => {
    const setup = compute();
    assert.deepEqual(
      setup.items.map((i) => i.state),
      Array(7).fill('done'),
    );
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, true);
    assert.deepEqual(setup.unread, []);
    assert.deepEqual(setup.commands, []);
    assert.equal(setup.note, undefined);
  });

  test('carries the check time, the webhook address and the organization name', () => {
    const setup = compute();
    assert.equal(setup.checkedAt, NOW.toISOString());
    assert.equal(setup.webhookAddress, ADDRESS);
    assert.equal(setup.organizationName, 'Northwind Messaging');
    assert.equal(setup.sandbox, false);
  });

  test('every item has a title and a detail, and a fix only when it is not done', () => {
    const open = compute({ ...channels({ sms: [] }), ...hooks(), webhookSecretSet: false });
    for (const entry of open.items) {
      assert.ok(entry.title.length > 0);
      assert.ok(entry.detail.length > 0);
      assert.equal(entry.fix === undefined, entry.state === 'done' || entry.id === 'us_number', entry.id);
    }
  });

  test('webhookUrlFor appends the path once', () => {
    assert.equal(webhookUrlFor('https://app.example.com'), ADDRESS);
    assert.equal(webhookUrlFor('https://app.example.com///'), ADDRESS);
  });
});

describe('the key item', () => {
  test('is done and shows the organization name', () => {
    const key = item('key');
    assert.equal(key.state, 'done');
    assert.match(key.detail, /Northwind Messaging/);
  });

  test('is done without a name when Sent gave none', () => {
    const setup = compute({ me: { ok: true, value: { name: null } } });
    assert.equal(setup.items[0]?.state, 'done');
    assert.equal(setup.organizationName, null);
  });

  test('is pending when the read failed', () => {
    const key = item('key', { me: { ok: false } });
    assert.equal(key.state, 'pending');
    assert.equal(key.detail, UNREADABLE);
  });
});

describe('the brand item', () => {
  test('is done when the US market has a brand', () => {
    assert.equal(item('brand').state, 'done');
  });

  test('is blocked without a brand and says what to do', () => {
    const brand = item('brand', channels({ sms: [market({ brand: null, campaign: null, campaigns: [] })] }));
    assert.equal(brand.state, 'blocked');
    assert.match(brand.fix ?? '', /Register the organization brand in the Sent dashboard/);
  });

  test('is blocked when an empty brand object is reported', () => {
    assert.equal(item('brand', channels({ sms: [market({ brand: {} })] })).state, 'blocked');
  });

  test('is blocked when the market has no compliance block', () => {
    assert.equal(item('brand', channels({ sms: [market(null)] })).state, 'blocked');
  });

  test('is blocked when the organization has no US market', () => {
    const brand = item('brand', channels({ sms: [] }));
    assert.equal(brand.state, 'blocked');
    assert.match(brand.detail, /no US market/);
  });

  test('is blocked when the channels answer is empty', () => {
    assert.equal(item('brand', channels({})).state, 'blocked');
  });

  test('ignores a brand on a market outside the US', () => {
    assert.equal(item('brand', channels({ sms: [market({ brand: BRAND }, { country: 'GB', number_type: 'ALPHANUMERIC' })] })).state, 'blocked');
  });

  test('reads the country without regard to case', () => {
    assert.equal(item('brand', channels({ sms: [market({ brand: BRAND }, { country: 'us' })] })).state, 'done');
  });

  test('is pending when the channels could not be read', () => {
    const brand = item('brand', { channels: { ok: false } });
    assert.equal(brand.state, 'pending');
    assert.equal(brand.detail, UNREADABLE);
  });
});

describe('the campaign item', () => {
  test('is done and says ACTIVE when a campaign is active', () => {
    const campaign = item('campaign');
    assert.equal(campaign.state, 'done');
    assert.match(campaign.detail, /ACTIVE/);
  });

  test('is blocked with the exact fix when the campaigns list is empty', () => {
    const campaign = item('campaign', channels(LIVE_SHAPE));
    assert.equal(campaign.state, 'blocked');
    assert.match(campaign.fix ?? '', /A tenant that must reach US phones needs a registered campaign\./);
    assert.match(campaign.fix ?? '', /POST \/v3\/channels\/sms/);
    assert.match(campaign.fix ?? '', /1 to 7 business days/);
    assert.match(campaign.fix ?? '', /without a US number/);
    assert.match(campaign.fix ?? '', /DELIVERY_003/);
  });

  test('is blocked when no campaign and no list are reported', () => {
    assert.equal(item('campaign', channels({ sms: [market({ brand: BRAND })] })).state, 'blocked');
  });

  test('is pending while the campaign is in review', () => {
    const campaign = item('campaign', channels(withCampaigns([{ id: 'c1', inherit: false, status: 'PENDING_REVIEW' }])));
    assert.equal(campaign.state, 'pending');
    assert.match(campaign.detail, /PENDING_REVIEW/);
    assert.match(campaign.detail, /1 to 7 business days/);
  });

  test('is pending while a registration is provisioned', () => {
    assert.equal(item('campaign', channels(withCampaigns([{ status: 'PROVISIONING' }]))).state, 'pending');
  });

  test('is done when one campaign is active and another was declined', () => {
    assert.equal(item('campaign', channels(withCampaigns([{ status: 'DECLINED' }, { status: 'ACTIVE' }]))).state, 'done');
  });

  test('is pending when one campaign is in review and another was declined', () => {
    assert.equal(item('campaign', channels(withCampaigns([{ status: 'DECLINED' }, { status: 'PENDING_REVIEW' }]))).state, 'pending');
  });

  test('is blocked when every campaign needs action, was declined or ended', () => {
    for (const status of ['ACTION_NEEDED', 'DECLINED', 'INACTIVE']) {
      const campaign = item('campaign', channels(withCampaigns([{ status }])));
      assert.equal(campaign.state, 'blocked', status);
      assert.match(campaign.detail, new RegExp(status));
    }
  });

  test('is done without a status when Sent reports none', () => {
    const campaign = item('campaign', channels(withCampaigns([{ id: 'c1', inherit: false }])));
    assert.equal(campaign.state, 'done');
    assert.match(campaign.detail, /did not report its status/);
  });

  test('falls back to the single campaign when the list is empty', () => {
    const state: ChannelsState = { sms: [market({ brand: BRAND, campaign: { status: 'ACTIVE' }, campaigns: [] })] };
    assert.equal(item('campaign', channels(state)).state, 'done');
  });

  test('reads the status without regard to case', () => {
    assert.equal(item('campaign', channels(withCampaigns([{ status: 'active' }]))).state, 'done');
  });

  test('is pending when the channels could not be read', () => {
    assert.equal(item('campaign', { channels: { ok: false } }).detail, UNREADABLE);
  });
});

describe('the US number item', () => {
  test('is done for an active TEN_DLC number and says a sender is never inherited', () => {
    const number = item('us_number');
    assert.equal(number.state, 'done');
    assert.match(number.detail, /never inherits a sender/);
  });

  test('does not count a local number', () => {
    assert.equal(item('us_number', channels({ sms: [market({ brand: BRAND }, { number_type: 'LOCAL' })] })).state, 'pending');
  });

  test('is pending while the number is provisioned', () => {
    const state: ChannelsState = { sms: [market({ brand: BRAND }, { status: 'PROVISIONING', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] };
    const number = item('us_number', channels(state));
    assert.equal(number.state, 'pending');
    assert.match(number.detail, /being provisioned/);
  });

  test('is pending without any market and says it blocks nothing', () => {
    const number = item('us_number', channels({ sms: [] }));
    assert.equal(number.state, 'pending');
    assert.match(number.detail, /blocks nothing/);
  });

  test('is done for an active market that lists no numbers', () => {
    assert.equal(item('us_number', channels({ sms: [market({ brand: BRAND }, { numbers: [] })] })).state, 'done');
  });

  test('is pending when every number is inactive', () => {
    const state: ChannelsState = { sms: [market({ brand: BRAND }, { numbers: [{ sender_value: '+15550100002', status: 'INACTIVE' }] })] };
    assert.equal(item('us_number', channels(state)).state, 'pending');
  });

  test('is pending when the channels could not be read', () => {
    assert.equal(item('us_number', { channels: { ok: false } }).detail, UNREADABLE);
  });
});

describe('the webhook item', () => {
  test('is done for a matching webhook with message events that is inheritable', () => {
    assert.equal(item('webhook').state, 'done');
  });

  test('is blocked when there is no webhook, with the setup command', () => {
    const webhook = item('webhook', hooks());
    assert.equal(webhook.state, 'blocked');
    assert.match(webhook.fix ?? '', /npm run setup:webhook -- https:\/\/app\.example\.com\/webhooks\/sent/);
    assert.ok(!(webhook.fix ?? '').includes('--force'));
  });

  test('is blocked when only a webhook for another address exists', () => {
    const webhook = item('webhook', hooks(hook({ url: 'https://other.example.com/webhooks/sent' })));
    assert.equal(webhook.state, 'blocked');
    assert.match(webhook.detail, /no webhook for/);
  });

  test('is blocked when the webhook is not inheritable and asks for a replacement', () => {
    const webhook = item('webhook', hooks(hook({ inheritable: false })));
    assert.equal(webhook.state, 'blocked');
    assert.match(webhook.detail, /not inheritable/);
    assert.match(webhook.fix ?? '', /--force/);
  });

  test('is blocked when the webhook is switched off', () => {
    const webhook = item('webhook', hooks(hook({ active: false })));
    assert.equal(webhook.state, 'blocked');
    assert.match(webhook.detail, /switched off/);
  });

  test('is blocked when the webhook has no message events', () => {
    const webhook = item('webhook', hooks(hook({ eventTypes: ['contact', 'template'] })));
    assert.equal(webhook.state, 'blocked');
    assert.match(webhook.detail, /does not receive message events/);
  });

  test('is blocked when the webhook lists no events at all', () => {
    assert.equal(item('webhook', hooks(hook({ eventTypes: [] }))).state, 'blocked');
  });

  test('accepts message.status style events and a wildcard', () => {
    assert.equal(item('webhook', hooks(hook({ eventTypes: ['message.delivered'] }))).state, 'done');
    assert.equal(item('webhook', hooks(hook({ eventTypes: ['*'] }))).state, 'done');
  });

  test('matches the address without regard to a trailing slash or the case of the host', () => {
    assert.equal(item('webhook', hooks(hook({ url: 'https://APP.example.com/webhooks/sent/' }))).state, 'done');
  });

  test('does not match the same host with another path', () => {
    assert.equal(item('webhook', hooks(hook({ url: 'https://app.example.com/hooks' }))).state, 'blocked');
  });

  test('is done when one of several webhooks for the address is right', () => {
    assert.equal(item('webhook', hooks(hook({ inheritable: false }), hook())).state, 'done');
  });

  test('is pending when the webhooks could not be read', () => {
    const webhook = item('webhook', { webhooks: { ok: false } });
    assert.equal(webhook.state, 'pending');
    assert.equal(webhook.detail, UNREADABLE);
  });
});

describe('the webhook secret item', () => {
  test('is done when the secret is set', () => {
    assert.equal(item('webhook_secret').state, 'done');
  });

  test('is blocked when it is not, with the restart advice', () => {
    const secret = item('webhook_secret', { webhookSecretSet: false });
    assert.equal(secret.state, 'blocked');
    assert.match(secret.fix ?? '', /secret printed by the setup script/);
    assert.match(secret.fix ?? '', /restart or redeploy/);
  });
});

describe('the sandbox item', () => {
  test('is done when sandbox mode is off', () => {
    assert.equal(item('sandbox').state, 'done');
  });

  test('in sandbox mode only this item is returned, pending, with a note', () => {
    const setup = compute({ sandbox: true });
    assert.deepEqual(
      setup.items.map((i) => i.id),
      ['sandbox'],
    );
    assert.equal(setup.items[0]?.state, 'pending');
    assert.match(setup.items[0]?.detail ?? '', /Nothing is delivered in sandbox mode/);
    assert.match(setup.note ?? '', /nothing was read from Sent/);
    assert.equal(setup.sandbox, true);
  });

  test('sandbox mode does not block creating tenants or requesting numbers', () => {
    const setup = compute({ sandbox: true });
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, true);
    assert.equal(setup.organizationName, null);
  });

  test('sandbox mode ignores whatever the reads returned', () => {
    const setup = compute({ sandbox: true, ...hooks(), webhookSecretSet: false });
    assert.equal(setup.items.length, 1);
    assert.deepEqual(setup.commands, []);
  });
});

describe('what is allowed', () => {
  test('a missing brand blocks creating tenants and numbers', () => {
    const setup = compute(channels({ sms: [] }));
    assert.equal(setup.canCreateTenants, false);
    assert.equal(setup.canRegisterUsNumbers, false);
  });

  test('a missing webhook blocks creating tenants', () => {
    assert.equal(compute(hooks()).canCreateTenants, false);
  });

  test('a missing secret blocks creating tenants', () => {
    assert.equal(compute({ webhookSecretSet: false }).canCreateTenants, false);
  });

  test('a missing campaign does not block creating tenants but blocks US numbers', () => {
    const setup = compute(channels(LIVE_SHAPE));
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, false);
  });

  test('a campaign in review does not allow US numbers yet', () => {
    const setup = compute(channels(withCampaigns([{ status: 'PENDING_REVIEW' }])));
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, false);
  });

  test('a campaign without a status counts as registered', () => {
    assert.equal(compute(channels(withCampaigns([{ id: 'c1' }]))).canRegisterUsNumbers, true);
  });

  test('a missing organization US sender blocks nothing', () => {
    const state: ChannelsState = { sms: [market({ brand: BRAND, campaigns: [{ status: 'ACTIVE' }] }, { numbers: [], status: 'ACTION_NEEDED' })] };
    const setup = compute(channels(state));
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, true);
  });

  test('an unreadable key does not block creating tenants', () => {
    const setup = compute({ me: { ok: false } });
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.organizationName, null);
  });

  test('unreadable channels leave US numbers unconfirmed and are listed', () => {
    const setup = compute({ channels: { ok: false } });
    assert.equal(setup.canRegisterUsNumbers, false);
    assert.equal(setup.canCreateTenants, true);
    assert.deepEqual(setup.unread, ['brand', 'campaign', 'us_number']);
  });

  test('every failed read lists its own items only', () => {
    assert.deepEqual(compute({ me: { ok: false } }).unread, ['key']);
    assert.deepEqual(compute({ webhooks: { ok: false } }).unread, ['webhook']);
    assert.deepEqual(compute({ me: { ok: false }, channels: { ok: false }, webhooks: { ok: false } }).unread, ['key', 'brand', 'campaign', 'us_number', 'webhook']);
  });

  test('a failed read leaves the other items as they were', () => {
    const setup = compute({ webhooks: { ok: false } });
    assert.equal(setup.items.find((i) => i.id === 'key')?.state, 'done');
    assert.equal(setup.items.find((i) => i.id === 'brand')?.state, 'done');
    assert.equal(setup.items.find((i) => i.id === 'webhook_secret')?.state, 'done');
  });
});

describe('the shape seen on the live organization', () => {
  const live = () => compute({ ...channels(LIVE_SHAPE), ...hooks() });
  const state = (id: PlatformSetupId) => live().items.find((i) => i.id === id)?.state;

  test('the brand is done', () => {
    assert.equal(state('brand'), 'done');
  });

  test('the campaign is blocked, which is why a tenant with a US number was refused', () => {
    assert.equal(state('campaign'), 'blocked');
  });

  test('the active TEN_DLC number is reported as informational and done', () => {
    assert.equal(state('us_number'), 'done');
  });

  test('the missing webhook is blocked', () => {
    assert.equal(state('webhook'), 'blocked');
  });

  test('the operator cannot create tenants or request US numbers yet', () => {
    assert.equal(live().canCreateTenants, false);
    assert.equal(live().canRegisterUsNumbers, false);
  });

  test('the commands name the webhook setup', () => {
    assert.deepEqual(live().commands, [`npm run setup:webhook -- ${ADDRESS}`]);
  });
});

describe('the commands', () => {
  test('a missing webhook gives the setup command', () => {
    assert.deepEqual(compute(hooks()).commands, [`npm run setup:webhook -- ${ADDRESS}`]);
  });

  test('an existing but wrong webhook gives the command with --force', () => {
    assert.deepEqual(compute(hooks(hook({ inheritable: false }))).commands, [`npm run setup:webhook -- ${ADDRESS} --force`]);
  });

  test('a missing secret adds the setting', () => {
    assert.deepEqual(compute({ webhookSecretSet: false }).commands, ['SENT_DM_WEBHOOK_SECRET=<the secret printed by the setup script>']);
  });

  test('both together list both, command first', () => {
    const commands = compute({ ...hooks(), webhookSecretSet: false }).commands;
    assert.equal(commands.length, 2);
    assert.match(commands[0] ?? '', /^npm run setup:webhook/);
    assert.match(commands[1] ?? '', /^SENT_DM_WEBHOOK_SECRET=/);
  });

  test('an unreadable webhook list gives no command', () => {
    assert.deepEqual(compute({ webhooks: { ok: false } }).commands, []);
  });
});

describe('the service', () => {
  // A failed read is logged. The log lines are not what these tests are about.
  beforeEach(() => {
    mock.method(console, 'error', () => undefined);
  });
  afterEach(() => mock.restoreAll());

  const base = { sandbox: false, webhookSecret: 'whsec_set' };
  const make = (over: Partial<typeof base> = {}) => {
    const sent = new FakeSent();
    sent.webhooks = [hook()];
    const clock = { ms: START };
    const service = createPlatformSetupService({ sent, config: { ...base, ...over }, now: () => clock.ms });
    return { sent, clock, service };
  };

  test('reads the organization, its channels and its webhooks once, with no profile id', async () => {
    const { sent, service } = make();
    await service.get(ADDRESS);
    assert.deepEqual(sent.calls.map((call) => call.method).sort(), ['listWebhooks', 'me', 'organizationChannels']);
    assert.ok(sent.calls.every((call) => call.profileId === null && call.scope === 'organization'));
    assert.equal(sent.of('channels').length, 0);
  });

  test('answers from the cache for 60 seconds', async () => {
    const { sent, clock, service } = make();
    const first = await service.get(ADDRESS);
    clock.ms += PLATFORM_SETUP_TTL_MS - 1;
    const second = await service.get(ADDRESS);
    assert.equal(second, first);
    assert.equal(sent.calls.length, 3);
  });

  test('reads again after the cache expires', async () => {
    const { sent, clock, service } = make();
    await service.get(ADDRESS);
    clock.ms += PLATFORM_SETUP_TTL_MS;
    const later = await service.get(ADDRESS);
    assert.equal(sent.calls.length, 6);
    assert.equal(later.checkedAt, new Date(START + PLATFORM_SETUP_TTL_MS).toISOString());
  });

  test('a forced refresh reads again at once', async () => {
    const { sent, service } = make();
    await service.get(ADDRESS);
    await service.get(ADDRESS, { force: true });
    assert.equal(sent.calls.length, 6);
  });

  test('a forced refresh shows a change Sent made meanwhile', async () => {
    const { sent, service } = make();
    assert.equal((await service.get(ADDRESS)).canCreateTenants, true);
    sent.webhooks = [];
    assert.equal((await service.get(ADDRESS)).canCreateTenants, true);
    assert.equal((await service.get(ADDRESS, { force: true })).canCreateTenants, false);
  });

  test('the refreshed value becomes the cached one', async () => {
    const { sent, service } = make();
    await service.get(ADDRESS);
    const fresh = await service.get(ADDRESS, { force: true });
    assert.equal(await service.get(ADDRESS), fresh);
    assert.equal(sent.calls.length, 6);
  });

  test('a different webhook address is not answered from the cache', async () => {
    const { sent, service } = make();
    await service.get(ADDRESS);
    const other = await service.get('https://other.example.com/webhooks/sent');
    assert.equal(sent.calls.length, 6);
    assert.equal(other.webhookAddress, 'https://other.example.com/webhooks/sent');
    assert.equal(other.items.find((i) => i.id === 'webhook')?.state, 'blocked');
  });

  test('a failed organization read turns only the key item pending', async () => {
    const { sent, service } = make();
    sent.failNext('me', sentError(500, 'INTERNAL_001', 'boom'));
    const setup = await service.get(ADDRESS);
    assert.deepEqual(setup.unread, ['key']);
    assert.equal(setup.items.find((i) => i.id === 'brand')?.state, 'done');
    assert.equal(setup.items.find((i) => i.id === 'webhook')?.state, 'done');
  });

  test('a failed channels read turns brand, campaign and number pending', async () => {
    const { sent, service } = make();
    sent.failNext('organizationChannels', new Error('network down'));
    const setup = await service.get(ADDRESS);
    assert.deepEqual(setup.unread, ['brand', 'campaign', 'us_number']);
    assert.equal(setup.items.find((i) => i.id === 'key')?.state, 'done');
  });

  test('a failed webhook read turns only the webhook item pending', async () => {
    const { sent, service } = make();
    sent.failNext('listWebhooks', sentError(429, 'RATE_001', 'Slow down'));
    const setup = await service.get(ADDRESS);
    assert.deepEqual(setup.unread, ['webhook']);
    assert.equal(setup.items.find((i) => i.id === 'webhook')?.detail, UNREADABLE);
  });

  test('every read failing does not throw', async () => {
    const { sent, service } = make();
    for (const method of ['me', 'organizationChannels', 'listWebhooks'] as const) sent.failAlways(method);
    const setup = await service.get(ADDRESS);
    assert.deepEqual(setup.unread, ['key', 'brand', 'campaign', 'us_number', 'webhook']);
    assert.equal(setup.items.length, 7);
  });

  test('a read that failed is read again by a forced refresh', async () => {
    const { sent, service } = make();
    sent.failNext('listWebhooks');
    assert.deepEqual((await service.get(ADDRESS)).unread, ['webhook']);
    assert.deepEqual((await service.get(ADDRESS, { force: true })).unread, []);
  });

  test('a failure is logged without the error reaching the caller', async () => {
    const { sent, service } = make();
    const lines: string[] = [];
    mock.method(console, 'error', (...args: unknown[]) => void lines.push(args.map(String).join(' ')));
    sent.failNext('me', new Error('simulated'));
    await service.get(ADDRESS);
    assert.ok(lines.some((line) => /Platform setup could not read the organization from Sent: simulated/.test(line)));
  });

  test('sandbox mode makes no Sent call', async () => {
    const { sent, service } = make({ sandbox: true });
    const setup = await service.get(ADDRESS);
    assert.equal(sent.calls.length, 0);
    assert.deepEqual(
      setup.items.map((i) => i.id),
      ['sandbox'],
    );
    await service.get(ADDRESS, { force: true });
    assert.equal(sent.calls.length, 0);
  });

  test('the secret item follows the config', async () => {
    const { service } = make({ webhookSecret: '' });
    const setup = await service.get(ADDRESS);
    assert.equal(setup.items.find((i) => i.id === 'webhook_secret')?.state, 'blocked');
    assert.equal(setup.canCreateTenants, false);
  });

  test('the secret value is never part of the answer', async () => {
    const { service } = make();
    assert.ok(!JSON.stringify(await service.get(ADDRESS)).includes('whsec_set'));
  });
});
