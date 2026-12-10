import assert from 'node:assert/strict';
import { describe, test, type TestContext } from 'node:test';
import SentDm from '@sentdm/sentdm';
import type { SenderProfile } from '@sentdm/sentdm/resources/sender-profiles';
import { createMockSent, type MockSentOptions } from '../scripts/mock-sent';
import { explainSentError } from '../src/errors';
import { createSent, MAX_LISTED_PROFILES, NO_SENDER, toOrganizationProfile } from '../src/sent';
import { type Body, ORG_KEY, sentError } from './helpers';

interface Seen {
  method: string;
  path: string;
  search: string;
  headers: Headers;
}

type Reply = { status: number; body?: unknown };

// The real SDK with a stub transport, so the request that goes on the wire is the one checked here.
function wire(...replies: Reply[]) {
  const seen: Seen[] = [];
  const queue = [...replies];
  const stub = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    seen.push({ method: init?.method ?? 'GET', path: url.pathname, search: url.search, headers: new Headers(init?.headers) });
    const reply = queue.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status, headers: { 'content-type': 'application/json' } });
  };
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: 'https://sent.test', fetch: stub, maxRetries: 0 });
  return { seen, client };
}

const market = (over: Record<string, unknown> = {}) => ({ country: 'US', number_type: 'TEN_DLC', status: 'ACTIVE', numbers: [], ...over });
const page = (profiles: unknown[], hasMore = false, number = 1) => ({
  status: 200,
  body: { success: true, data: { sender_profiles: profiles, pagination: { page: number, page_size: 50, has_more: hasMore } } },
});
const profile = (id: string, over: Record<string, unknown> = {}) => ({ id, name: `Profile ${id}`, short_name: `Short${id}`, channels: { sms: [] }, ...over });

describe('listProfiles on the wire', () => {
  test('is a plain GET of /v3/sender-profiles with a page size and no profile header', async () => {
    const { seen, client } = wire(page([profile('p1')]));
    await createSent({ sandbox: false }, client).organization.listProfiles();
    assert.equal(seen.length, 1);
    assert.equal(seen[0]?.method, 'GET');
    assert.match(seen[0]?.path ?? '', /\/v3\/sender-profiles$/);
    assert.match(seen[0]?.search ?? '', /page_size=50/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), null);
    assert.equal(seen[0]?.headers.get('idempotency-key'), null);
  });

  test('returns the id, name, sender name, status and US sender of each profile', async () => {
    const { client } = wire(page([profile('p1', { channels: { sms: [market({ status: 'PROVISIONING' })] } })]));
    const [listed] = await createSent({ sandbox: false }, client).organization.listProfiles();
    assert.deepEqual(listed, { id: 'p1', name: 'Profile p1', shortName: 'Shortp1', status: 'PROVISIONING', usSender: 'PROVISIONING' });
  });

  test('follows the pages until Sent says there are no more', async () => {
    const { seen, client } = wire(page([profile('p1')], true, 1), page([profile('p2')], true, 2), page([profile('p3')], false, 3));
    const listed = await createSent({ sandbox: false }, client).organization.listProfiles();
    assert.deepEqual(listed.map((p) => p.id), ['p1', 'p2', 'p3']);
    assert.deepEqual(seen.map((s) => new URL(`https://x${s.search}`).searchParams.get('page')), [null, '2', '3']);
  });

  test('stops at the cap', async () => {
    const many = Array.from({ length: 50 }, (_, n) => profile(`p${n}`));
    const pages = Array.from({ length: 30 }, (_, n) => page(many.map((p) => ({ ...p, id: `${p.id}-${n}` })), true, n + 1));
    const { client } = wire(...pages);
    const listed = await createSent({ sandbox: false }, client).organization.listProfiles();
    assert.equal(listed.length, MAX_LISTED_PROFILES);
  });

  test('an empty answer is an empty list', async () => {
    const { client } = wire({ status: 200, body: { success: true, data: {} } });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.listProfiles(), []);
  });

  test('never carries a profile api key, even when Sent sends one', async () => {
    const { client } = wire(page([profile('p1', { api_key: 'profile-key-that-must-be-dropped' })]));
    const listed = await createSent({ sandbox: false }, client).organization.listProfiles();
    assert.ok(!JSON.stringify(listed).includes('profile-key'));
  });

  test('an error is the SDK error, and explainSentError maps it like the other calls', async () => {
    const { client } = wire({ status: 401, body: { error: { code: 'AUTH_001', message: 'Invalid key' } } });
    const failure = await createSent({ sandbox: false }, client).organization.listProfiles().catch((err: unknown) => err);
    assert.ok(failure instanceof SentDm.AuthenticationError);
    const explained = explainSentError(failure);
    assert.equal(explained?.status, 502);
    assert.match(explained?.message ?? '', /SENT_DM_API_KEY/);
  });

  test('a rate limit maps to 429', async () => {
    const explained = explainSentError(sentError(429, 'RATE_001', 'Slow down'));
    assert.equal(explained?.status, 429);
  });

  test('sandbox mode still reads the list and sends no sandbox flag with it', async () => {
    const { seen, client } = wire(page([profile('p1')]));
    await createSent({ sandbox: true }, client).organization.listProfiles();
    assert.equal(seen[0]?.search.includes('sandbox'), false);
  });
});

describe('toOrganizationProfile', () => {
  const sms = (...markets: Record<string, unknown>[]) => ({ id: 'p1', name: 'Cedar Hill Bakery', short_name: 'CedarHill', channels: { sms: markets } }) as SenderProfile;

  test('a profile without an id is dropped', () => {
    assert.equal(toOrganizationProfile({ name: 'No id' }), null);
  });

  test('a profile without any market has no sender', () => {
    assert.deepEqual(toOrganizationProfile(sms()), { id: 'p1', name: 'Cedar Hill Bakery', shortName: 'CedarHill', status: NO_SENDER, usSender: null });
  });

  test('a profile with no channels at all has no sender', () => {
    assert.equal(toOrganizationProfile({ id: 'p1', name: 'Bare' })?.status, NO_SENDER);
  });

  test('a missing sender name is null', () => {
    assert.equal(toOrganizationProfile({ id: 'p1', name: 'Bare' })?.shortName, null);
  });

  test('an active market beats one that is still provisioning, which beats a blocked one', () => {
    assert.equal(toOrganizationProfile(sms(market({ country: 'GB', status: 'ACTION_NEEDED' }), market({ country: 'CA', status: 'PROVISIONING' })))?.status, 'PROVISIONING');
    assert.equal(toOrganizationProfile(sms(market({ country: 'GB', status: 'ACTIVE' }), market({ country: 'US', status: 'ACTION_NEEDED' })))?.status, 'ACTIVE');
  });

  test('the US sender reports the US market even when another country is better', () => {
    const listed = toOrganizationProfile(sms(market({ country: 'GB', status: 'ACTIVE' }), market({ country: 'US', status: 'PENDING_REVIEW' })));
    assert.equal(listed?.status, 'ACTIVE');
    assert.equal(listed?.usSender, 'PENDING_REVIEW');
  });

  test('a non US market alone leaves the US sender null', () => {
    assert.equal(toOrganizationProfile(sms(market({ country: 'GB' })))?.usSender, null);
  });

  test('at the same rank the US market is preferred for the status', () => {
    assert.equal(toOrganizationProfile(sms(market({ country: 'GB', status: 'ACTION_NEEDED' }), market({ country: 'US', status: 'INACTIVE' })))?.status, 'INACTIVE');
  });
});

async function startMock(t: TestContext, options: MockSentOptions = {}) {
  const mock = createMockSent({ delayMs: 0, ...options });
  const { url } = await mock.listen(0);
  t.after(() => mock.close());
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: url, maxRetries: 0 });
  return { mock, url, sent: createSent({ sandbox: false }, client) };
}

const post = (url: string, body: unknown) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

describe('mock Sent: the profile list', () => {
  test('GET /v3/sender-profiles needs a key', async (t) => {
    const { url } = await startMock(t);
    const res = await fetch(`${url}/v3/sender-profiles`);
    assert.equal(res.status, 401);
  });

  test('an organization with no profile lists none, in the Sent envelope', async (t) => {
    const { url } = await startMock(t);
    const res = await fetch(`${url}/v3/sender-profiles`, { headers: { 'x-api-key': ORG_KEY } });
    const body: Body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.success, true);
    assert.deepEqual(body.data.sender_profiles, []);
    assert.equal(body.data.pagination.has_more, false);
    assert.ok(body.meta.request_id);
  });

  test('the app client lists what the mock holds, newest first', async (t) => {
    const { sent } = await startMock(t);
    await sent.organization.createProfile({ name: 'Maple Street Dental', shortName: 'MapleDental', inheritCompliance: true, usNumber: false, billing: 'organization', idempotencyKey: 'k1' });
    await sent.organization.createProfile({ name: 'Lakeside Fitness', shortName: 'Lakeside', inheritCompliance: true, usNumber: false, billing: 'organization', idempotencyKey: 'k2' });
    const listed = await sent.organization.listProfiles();
    assert.deepEqual(listed.map((p) => p.name), ['Lakeside Fitness', 'Maple Street Dental']);
    assert.deepEqual(listed.map((p) => p.status), [NO_SENDER, NO_SENDER]);
  });

  test('a profile with a US sender lists its market status', async (t) => {
    const { sent, url } = await startMock(t);
    const created = await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery', shortName: 'CedarHill', sender: 'active' });
    const id = ((await created.json()) as Body).profile.id as string;
    const [listed] = await sent.organization.listProfiles();
    assert.deepEqual(listed, { id, name: 'Cedar Hill Bakery', shortName: 'CedarHill', status: 'ACTIVE', usSender: 'ACTIVE' });
  });

  test('pages with page and page_size and reports whether there are more', async (t) => {
    const { url, mock } = await startMock(t);
    for (let n = 0; n < 5; n++) await post(`${url}/__mock/profiles`, { name: `Bakery ${n}`, shortName: `Bakery${n}` });
    assert.equal(mock.profiles.size, 5);
    const first: Body = await (await fetch(`${url}/v3/sender-profiles?page=1&page_size=2`, { headers: { 'x-api-key': ORG_KEY } })).json();
    const last: Body = await (await fetch(`${url}/v3/sender-profiles?page=3&page_size=2`, { headers: { 'x-api-key': ORG_KEY } })).json();
    assert.deepEqual(first.data.sender_profiles.map((p: { name: string }) => p.name), ['Bakery 4', 'Bakery 3']);
    assert.equal(first.data.pagination.has_more, true);
    assert.equal(first.data.pagination.total_count, 5);
    assert.deepEqual(last.data.sender_profiles.map((p: { name: string }) => p.name), ['Bakery 0']);
    assert.equal(last.data.pagination.has_more, false);
  });

  test('the client follows the pages through the mock', async (t) => {
    const { url, sent } = await startMock(t);
    for (let n = 0; n < 55; n++) await post(`${url}/__mock/profiles`, { name: `Bakery ${n}`, shortName: `Bakery${n}` });
    assert.equal((await sent.organization.listProfiles()).length, 55);
  });

  test('a deleted profile leaves the list', async (t) => {
    const { sent } = await startMock(t);
    const created = await sent.organization.createProfile({ name: 'Maple Street Dental', shortName: 'MapleDental', inheritCompliance: true, usNumber: false, billing: 'organization', idempotencyKey: 'k1' });
    await sent.organization.deleteProfile(created.profileId);
    assert.deepEqual(await sent.organization.listProfiles(), []);
  });

  test('the --demo profiles are listed with their senders', async (t) => {
    const { sent } = await startMock(t, { demoProfiles: true });
    const listed = await sent.organization.listProfiles();
    assert.equal(listed.length, 3);
    assert.equal(listed.filter((p) => p.status === 'ACTIVE').length, 2);
    assert.equal(listed.filter((p) => p.status === NO_SENDER).length, 1);
  });

  test('reading one profile still works next to the list', async (t) => {
    const { sent, url } = await startMock(t);
    const created = await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery', shortName: 'CedarHill' });
    const id = ((await created.json()) as Body).profile.id as string;
    assert.deepEqual(await sent.organization.getProfile(id), { id, name: 'Cedar Hill Bakery' });
  });
});

describe('mock Sent: adding an existing profile', () => {
  test('answers 201 with the new profile and keeps it in mock.profiles', async (t) => {
    const { url, mock } = await startMock(t);
    const res = await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery', shortName: 'CedarHill' });
    const body: Body = await res.json();
    assert.equal(res.status, 201);
    assert.equal(body.profile.name, 'Cedar Hill Bakery');
    assert.equal(mock.profiles.get(body.profile.id)?.shortName, 'CedarHill');
  });

  test('the sender name defaults to the letters and digits of the name', async (t) => {
    const { url, mock } = await startMock(t);
    const body: Body = await (await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery & Cafe' })).json();
    assert.equal(mock.profiles.get(body.profile.id)?.shortName, 'Cedar Hill');
  });

  test('a new profile has the three approved system templates', async (t) => {
    const { url, mock } = await startMock(t);
    const body: Body = await (await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery' })).json();
    assert.equal(mock.profiles.get(body.profile.id)?.templates.size, 3);
  });

  test('a sender of ACTIVE or PROVISIONING adds a US market', async (t) => {
    const { url, mock } = await startMock(t);
    const body: Body = await (await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery', sender: 'PROVISIONING' })).json();
    assert.equal(mock.profiles.get(body.profile.id)?.markets.get('US')?.status, 'PROVISIONING');
  });

  for (const [what, body] of [
    ['no name', {}],
    ['a blank name', { name: '   ' }],
    ['a sender name of two characters', { name: 'Cedar Hill Bakery', shortName: 'ab' }],
    ['an unknown sender state', { name: 'Cedar Hill Bakery', sender: 'LIVE' }],
  ] as const) {
    test(`${what} is a 400 with details and adds nothing`, async (t) => {
      const { url, mock } = await startMock(t);
      const res = await post(`${url}/__mock/profiles`, body);
      assert.equal(res.status, 400);
      assert.equal(((await res.json()) as Body).error.code, 'VALIDATION_001');
      assert.equal(mock.profiles.size, 0);
    });
  }

  test('GET /__mock/profiles still lists the profiles', async (t) => {
    const { url } = await startMock(t);
    await post(`${url}/__mock/profiles`, { name: 'Cedar Hill Bakery', shortName: 'CedarHill' });
    const list: Body = await (await fetch(`${url}/__mock/profiles`)).json();
    assert.deepEqual(list.profiles.map((p: { name: string }) => p.name), ['Cedar Hill Bakery']);
  });
});
