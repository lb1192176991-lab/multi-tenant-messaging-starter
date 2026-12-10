import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import SentDm from '@sentdm/sentdm';
import { createMockSent, DEMO_ORGANIZATION, MOCK_ORGANIZATION_NAME, type MockSentOptions, USAGE } from '../scripts/mock-sent';
import { computePlatformSetup, createPlatformSetupService, type PlatformInput } from '../src/platform';
import { createSent } from '../src/sent';
import { type Body, ORG_KEY, START } from './helpers';

const HOOK_URL = 'http://localhost:3000/webhooks/sent';

async function startMock(t: TestContext, options: MockSentOptions = {}) {
  const mock = createMockSent({ delayMs: 0, templateApprovalMs: 0, now: () => START, webhookUrl: HOOK_URL, ...options });
  const { url } = await mock.listen(0);
  t.after(() => mock.close());
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: url, maxRetries: 0 });
  const control = async (body: unknown): Promise<{ status: number; body: Body }> => {
    const res = await fetch(`${url}/__mock/organization`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  return { mock, url, client, control, sent: createSent({ sandbox: false }, client) };
}

const smsOf = async (client: SentDm) => (await client.channels.list()).data?.sms ?? [];

describe('GET /v3/me on the mock', () => {
  test('answers for an organization', async (t) => {
    const { client } = await startMock(t);
    const me = (await client.me.retrieve()).data;
    assert.equal(me?.type, 'organization');
    assert.equal(me?.name, MOCK_ORGANIZATION_NAME);
  });

  test('needs an api key like the other routes', async (t) => {
    const { url } = await startMock(t);
    assert.equal((await fetch(`${url}/v3/me`)).status, 401);
  });

  test('the SDK wrapper reads the name', async (t) => {
    const { sent } = await startMock(t);
    assert.deepEqual(await sent.organization.me(), { name: MOCK_ORGANIZATION_NAME });
  });
});

describe('the organization channels on the mock', () => {
  test('a mock without --demo has nothing registered', async (t) => {
    const { client, mock } = await startMock(t);
    assert.deepEqual(await smsOf(client), []);
    assert.deepEqual(mock.organization, { brand: false, campaign: 'none', usNumber: false });
  });

  test('--demo preloads a brand, an active campaign and one active US number', async (t) => {
    const { client } = await startMock(t, { demoProfiles: true });
    const [us, ...rest] = await smsOf(client);
    assert.equal(rest.length, 0);
    assert.equal(us?.country, 'US');
    assert.equal(us?.number_type, 'TEN_DLC');
    assert.equal(us?.status, 'ACTIVE');
    assert.equal(us?.numbers?.length, 1);
    assert.equal(us?.numbers?.[0]?.status, 'ACTIVE');
    assert.ok(us?.compliance?.brand);
    assert.equal(us?.compliance?.campaigns?.length, 1);
    assert.equal(us?.compliance?.campaigns?.[0]?.status, 'ACTIVE');
    assert.deepEqual(DEMO_ORGANIZATION, { brand: true, campaign: 'active', usNumber: true });
  });

  test('the organization option overrides the start state', async (t) => {
    const { mock } = await startMock(t, { demoProfiles: true, organization: { campaign: 'pending' } });
    assert.deepEqual(mock.organization, { brand: true, campaign: 'pending', usNumber: true });
  });

  test('a profile scoped call still answers for the profile, not the organization', async (t) => {
    const { client, sent } = await startMock(t, { demoProfiles: true });
    const { profileId } = await sent.organization.createProfile({
      name: 'Maple Street Dental',
      shortName: 'MapleDental',
      inheritCompliance: true,
      usNumber: false,
      billing: 'organization',
      idempotencyKey: 'tenant-t1-create-1',
    });
    const own = (await client.channels.list({ 'x-profile-id': profileId })).data;
    assert.deepEqual(own?.sms, []);
    assert.notEqual(own?.customer_id, 'mock-organization');
  });

  test('an unknown profile id is still a 404', async (t) => {
    const { client } = await startMock(t);
    await assert.rejects(client.channels.list({ 'x-profile-id': 'missing' }), SentDm.NotFoundError);
  });
});

describe('POST /__mock/organization', () => {
  test('sets the campaign to pending, which reads PENDING_REVIEW', async (t) => {
    const { client, control } = await startMock(t, { demoProfiles: true });
    const res = await control({ campaign: 'pending', usNumber: false });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.organization, { brand: true, campaign: 'pending', usNumber: false });
    const [us] = await smsOf(client);
    assert.equal(us?.status, 'PENDING_REVIEW');
    assert.equal(us?.compliance?.campaigns?.[0]?.status, 'PENDING_REVIEW');
    assert.deepEqual(us?.numbers, []);
  });

  test('sets the campaign to none, which reads an empty campaigns list', async (t) => {
    const { client, control } = await startMock(t, { demoProfiles: true });
    await control({ campaign: 'none' });
    const [us] = await smsOf(client);
    assert.deepEqual(us?.compliance?.campaigns, []);
    assert.equal(us?.compliance?.campaign, null);
  });

  test('brand false leaves the brand out', async (t) => {
    const { client, control } = await startMock(t, { demoProfiles: true });
    await control({ brand: false });
    const [us] = await smsOf(client);
    assert.equal(us?.compliance?.brand, null);
  });

  test('keys that are left out keep their value', async (t) => {
    const { mock, control } = await startMock(t, { demoProfiles: true });
    await control({ usNumber: false });
    assert.deepEqual(mock.organization, { brand: true, campaign: 'active', usNumber: false });
    await control({});
    assert.deepEqual(mock.organization, { brand: true, campaign: 'active', usNumber: false });
  });

  test('turning everything off reads no market, as a new account does', async (t) => {
    const { client, control } = await startMock(t, { demoProfiles: true });
    await control({ brand: false, campaign: 'none', usNumber: false });
    assert.deepEqual(await smsOf(client), []);
  });

  test('reproduces the shape seen live: a brand, no campaign, an active number', async (t) => {
    const { client, control } = await startMock(t);
    await control({ brand: true, campaign: 'none', usNumber: true });
    const [us] = await smsOf(client);
    assert.ok(us?.compliance?.brand);
    assert.deepEqual(us?.compliance?.campaigns, []);
    assert.equal(us?.numbers?.[0]?.status, 'ACTIVE');
  });

  test('refuses a campaign state that does not exist', async (t) => {
    const { control, mock } = await startMock(t);
    const res = await control({ campaign: 'approved' });
    assert.equal(res.status, 400);
    assert.deepEqual(res.body.error.details.campaign, ['campaign must be one of none, pending, active.']);
    assert.equal(mock.organization.campaign, 'none');
  });

  test('refuses values of the wrong type and changes nothing', async (t) => {
    const { control, mock } = await startMock(t);
    const res = await control({ brand: 'yes', usNumber: 1, campaign: 'active' });
    assert.equal(res.status, 400);
    assert.ok(res.body.error.details.brand);
    assert.ok(res.body.error.details.usNumber);
    assert.deepEqual(mock.organization, { brand: false, campaign: 'none', usNumber: false });
  });

  test('needs no api key', async (t) => {
    const { control } = await startMock(t);
    assert.equal((await control({ brand: true })).status, 200);
  });

  test('a GET on the control route is not found', async (t) => {
    const { url } = await startMock(t);
    assert.equal((await fetch(`${url}/__mock/organization`)).status, 404);
  });
});

describe('GET /v3/webhooks on the mock', () => {
  test('returns one inheritable webhook for the configured address', async (t) => {
    const { client } = await startMock(t);
    const page = (await client.webhooks.list().asResponse()).clone();
    const body = (await page.json()) as Body;
    assert.equal(body.data.webhooks.length, 1);
    const [hook] = body.data.webhooks;
    assert.equal(hook.endpoint_url, HOOK_URL);
    assert.deepEqual(hook.event_types, ['message']);
    assert.equal(hook.is_inheritable, true);
    assert.equal(hook.is_active, true);
  });

  test('returns none when the mock has no webhook address', async (t) => {
    const { sent } = await startMock(t, { webhookUrl: undefined });
    assert.deepEqual(await sent.organization.listWebhooks(), []);
  });

  test('needs an api key', async (t) => {
    const { url } = await startMock(t);
    assert.equal((await fetch(`${url}/v3/webhooks`)).status, 401);
  });

  test('the SDK wrapper maps the fields', async (t) => {
    const { sent } = await startMock(t);
    assert.deepEqual(await sent.organization.listWebhooks(), [{ url: HOOK_URL, eventTypes: ['message'], inheritable: true, active: true }]);
  });

  test('the SDK wrapper reads the organization channels with no profile id', async (t) => {
    const { sent } = await startMock(t, { demoProfiles: true });
    const state = await sent.organization.channels();
    assert.equal(state.sms?.[0]?.country, 'US');
  });
});

describe('the platform setup against the mock', () => {
  const read = async (sent: ReturnType<typeof createSent>, over: Partial<PlatformInput> = {}) => {
    const [me, channels, webhooks] = await Promise.all([sent.organization.me(), sent.organization.channels(), sent.organization.listWebhooks()]);
    return computePlatformSetup(
      { sandbox: false, webhookSecretSet: true, webhookUrl: HOOK_URL, me: { ok: true, value: me }, channels: { ok: true, value: channels }, webhooks: { ok: true, value: webhooks }, ...over },
      new Date(START),
    );
  };

  test('--demo reads as fully set up', async (t) => {
    const { sent } = await startMock(t, { demoProfiles: true });
    const setup = await read(sent);
    assert.deepEqual(setup.items.map((i) => i.state), Array(7).fill('done'));
    assert.equal(setup.organizationName, MOCK_ORGANIZATION_NAME);
  });

  test('a plain mock reads as a new account: brand and campaign blocked, webhook done', async (t) => {
    const { sent } = await startMock(t);
    const setup = await read(sent);
    const state = (id: string) => setup.items.find((i) => i.id === id)?.state;
    assert.equal(state('brand'), 'blocked');
    assert.equal(state('campaign'), 'blocked');
    assert.equal(state('webhook'), 'done');
    assert.equal(setup.canCreateTenants, false);
  });

  test('moving the campaign to pending then active moves the item with it', async (t) => {
    const { sent, control } = await startMock(t, { demoProfiles: true });
    await control({ campaign: 'pending' });
    assert.equal((await read(sent)).items.find((i) => i.id === 'campaign')?.state, 'pending');
    await control({ campaign: 'active' });
    assert.equal((await read(sent)).items.find((i) => i.id === 'campaign')?.state, 'done');
  });

  test('the mock webhook matches only its own address', async (t) => {
    const { sent } = await startMock(t, { demoProfiles: true });
    const setup = await read(sent, { webhookUrl: 'https://app.example.com/webhooks/sent' });
    assert.equal(setup.items.find((i) => i.id === 'webhook')?.state, 'blocked');
  });

  test('the service works end to end against the mock', async (t) => {
    const { sent } = await startMock(t, { demoProfiles: true });
    const service = createPlatformSetupService({ sent, config: { sandbox: false, webhookSecret: 'whsec_x' }, now: () => START });
    const setup = await service.get(HOOK_URL);
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, true);
    assert.deepEqual(setup.unread, []);
  });

  test('the service reports a rejected key as a pending key item', async (t) => {
    const { url } = await startMock(t);
    const sent = createSent({ sandbox: false }, new SentDm({ apiKey: ' ', baseURL: url, maxRetries: 0 }));
    const lines: string[] = [];
    const before = console.error;
    console.error = (...args: unknown[]) => void lines.push(args.join(' '));
    try {
      const setup = await createPlatformSetupService({ sent, config: { sandbox: false, webhookSecret: 'whsec_x' }, now: () => START }).get(HOOK_URL);
      assert.ok(setup.unread.includes('key'));
    } finally {
      console.error = before;
    }
  });
});

describe('the mock usage text', () => {
  test('documents the new routes and --demo organization', () => {
    assert.match(USAGE, /GET {4}\/v3\/me/);
    assert.match(USAGE, /GET {4}\/v3\/webhooks/);
    assert.match(USAGE, /POST \/__mock\/organization/);
    assert.match(USAGE, /brand and campaign are done and it has one active US number/);
  });
});
