import assert from 'node:assert/strict';
import { after, afterEach, beforeEach, describe, test } from 'node:test';
import SentDm from '@sentdm/sentdm';
import { createMockSent, DEMO_ORGANIZATION, type MockSent } from '../scripts/mock-sent';
import { type Api, createApi } from '../src/api';
import { loadConfig } from '../src/config';
import { createSent } from '../src/sent';
import type { Store } from '../src/store';
import { type Body, baseEnv, Jar, OPERATOR_PASSWORD, ORG_KEY, START } from './helpers';
import { openTestStore, rawRows } from './store-open';

// The whole app against the offline mock, so every request the app makes to Sent is in the mock's request log.
let mock: MockSent;
let api: Api;
let store: Store;
let closeStore: () => Promise<void>;
let baseUrl: string;
let sentLog: string[];
let consoleLines: string[];
const consoleMethods = ['log', 'info', 'warn', 'error', 'debug'] as const;
const originalConsole = Object.fromEntries(consoleMethods.map((name) => [name, console[name]]));

// The organization of --demo has the brand and campaign that a US number inherits.
async function boot(senderActivationMs: number) {
  mock = createMockSent({ delayMs: 0, templateApprovalMs: 0, senderActivationMs, organization: DEMO_ORGANIZATION, now: () => START, log: (line) => sentLog.push(line) });
  baseUrl = (await mock.listen(0)).url;
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: baseUrl, maxRetries: 0 });
  let counter = 0;
  api = createApi({ store, sent: createSent({ sandbox: false }, client), config: loadConfig(baseEnv()), now: () => START, random: () => `id${++counter}` });
}

function restoreConsole() {
  for (const name of consoleMethods) console[name] = originalConsole[name] as (typeof console)[typeof name];
}

beforeEach(async () => {
  sentLog = [];
  consoleLines = [];
  for (const name of consoleMethods) console[name] = (...args: unknown[]) => void consoleLines.push(args.map(String).join(' '));
  const opened = await openTestStore();
  store = opened.store;
  closeStore = opened.close;
  await boot(0);
});

afterEach(async () => {
  restoreConsole();
  await mock.close();
  await closeStore();
});

after(restoreConsole);

async function operator() {
  const jar = new Jar();
  const call = async (method: string, path: string, body?: unknown) => {
    const headers: Record<string, string> = { cookie: jar.header() };
    if (method !== 'GET') headers['content-type'] = 'application/json';
    const res = await api(new Request(`http://localhost${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) }));
    jar.absorb(res.headers);
    const text = await res.text();
    let parsed: Body = text;
    try {
      parsed = JSON.parse(text);
    } catch {}
    return { status: res.status, body: parsed, text };
  };
  const login = await call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD });
  assert.equal(login.status, 200);
  return call;
}

const identity = { name: 'Maple Street Dental', shortName: 'Maple', ownerEmail: 'owner@example.com' };
const requests = (method: string) => sentLog.filter((line) => line.startsWith(`${method} /v3/`));

describe('the app creates and deletes profiles at the sender profiles endpoints', () => {
  test('a created tenant makes one POST /v3/sender-profiles and no deprecated profiles call', async () => {
    const call = await operator();
    const res = await call('POST', '/api/operator/tenants', { ...identity, inheritCompliance: true, billing: 'organization', usNumber: true });
    assert.equal(res.status, 201);
    assert.deepEqual(requests('POST').filter((line) => line.includes('profiles')), ['POST /v3/sender-profiles 201']);
    assert.ok(sentLog.every((line) => !/\/v3\/profiles/.test(line)), sentLog.join('\n'));
    assert.ok(mock.profiles.has(res.body.tenant.profileId));
  });

  test('a tenant created with a 202 answer is saved with the profile id', async () => {
    await mock.close();
    await boot(60_000);
    const call = await operator();
    const res = await call('POST', '/api/operator/tenants', { ...identity, inheritCompliance: true, billing: 'organization', usNumber: true });
    assert.equal(res.status, 201);
    assert.ok(sentLog.includes('POST /v3/sender-profiles 202'), sentLog.join('\n'));
    assert.ok(mock.profiles.has(res.body.tenant.profileId));
  });

  test('deleting a created tenant makes one DELETE /v3/sender-profiles/{id} and no deprecated profiles call', async () => {
    const call = await operator();
    const created = await call('POST', '/api/operator/tenants', { ...identity, inheritCompliance: true, billing: 'profile' });
    const profileId = created.body.tenant.profileId as string;
    const res = await call('DELETE', `/api/operator/tenants/${created.body.tenant.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.profileDeleted, true);
    assert.deepEqual(requests('DELETE'), [`DELETE /v3/sender-profiles/${profileId} 204`]);
    assert.ok(sentLog.every((line) => !/\/v3\/profiles/.test(line)), sentLog.join('\n'));
    assert.equal(mock.profiles.has(profileId), false);
  });

  test('deleting a linked tenant never reaches Sent and leaves the profile there', async () => {
    const call = await operator();
    const added = await fetch(`${baseUrl}/__mock/profiles`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Cedar Hill Bakery', shortName: 'CedarHill', sender: 'ACTIVE' }) });
    const addedBody: Body = await added.json();
    const profileId: string = addedBody.profile.id;
    const linked = await call('POST', '/api/operator/tenants', { ...identity, existingProfileId: profileId });
    assert.equal(linked.status, 201);
    sentLog.length = 0;
    const res = await call('DELETE', `/api/operator/tenants/${linked.body.tenant.id}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.profileDeleted, false);
    assert.deepEqual(requests('DELETE'), []);
    assert.ok(sentLog.every((line) => !/^(DELETE|POST) \/v3\/(sender-)?profiles/.test(line)), sentLog.join('\n'));
    assert.ok(mock.profiles.has(profileId));
  });

  test('the one time api_key of the profile is not stored, returned or logged by the app', async () => {
    const call = await operator();
    const res = await call('POST', '/api/operator/tenants', { ...identity, inheritCompliance: true, billing: 'organization', usNumber: true });
    assert.equal(res.status, 201);
    const profile = mock.profiles.get(res.body.tenant.profileId);
    const apiKey = profile?.apiKey ?? '';
    assert.match(apiKey, /^mock_profile_key_/);
    const everything = [
      res.text,
      (await call('GET', '/api/operator/tenants')).text,
      (await call('GET', `/api/operator/tenants/${res.body.tenant.id}`)).text,
      consoleLines.join('\n'),
      sentLog.join('\n'),
      JSON.stringify(await rawRows(store, 'SELECT * FROM tenants')),
      JSON.stringify(await rawRows(store, 'SELECT * FROM tenant_users')),
    ].join('\n');
    assert.ok(!everything.includes(apiKey));
    assert.ok(!everything.includes('mock_profile_key_'));
  });

  test('the old create, complete and delete routes are gone from the mock', async () => {
    const headers = { 'x-api-key': ORG_KEY, 'content-type': 'application/json' };
    const created = await fetch(`${baseUrl}/v3/profiles`, { method: 'POST', headers, body: JSON.stringify({ name: 'Maple Street Dental', short_name: 'Maple' }) });
    assert.equal(created.status, 404);
    assert.equal(mock.profiles.size, 0);
    const sender = await fetch(`${baseUrl}/v3/sender-profiles`, { method: 'POST', headers, body: JSON.stringify({ name: 'Maple Street Dental', short_name: 'Maple' }) });
    const senderBody: Body = await sender.json();
    const id: string = senderBody.data.id;
    assert.equal((await fetch(`${baseUrl}/v3/profiles/${id}`, { method: 'DELETE', headers })).status, 404);
    assert.equal((await fetch(`${baseUrl}/v3/profiles/${id}/complete`, { method: 'POST', headers, body: '{}' })).status, 404);
    assert.ok(mock.profiles.has(id));
  });
});
