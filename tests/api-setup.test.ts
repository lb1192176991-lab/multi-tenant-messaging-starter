import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { PlatformSetup } from '../lib/client/types';
import { PLATFORM_SETUP_TTL_MS } from '../src/platform';
import { createHarness, type Harness, noSenderChannels, readyOrganizationChannels, WEBHOOK_SECRET } from './helpers';

const setupOf = (res: { body: unknown }) => res.body as PlatformSetup;
const orgCalls = (h: Harness) => h.sent.calls.filter((call) => call.scope === 'organization');

describe('GET /api/operator/setup', () => {
  test('answers 401 without a session', async () => {
    const h = await createHarness();
    const res = await h.call('GET', '/api/operator/setup');
    assert.equal(res.status, 401);
    assert.equal(h.sent.calls.length, 0);
  });

  test('refuses a tenant session', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('GET', '/api/operator/setup');
    assert.equal(res.status, 401);
    assert.equal(h.sent.of('me').length, 0);
  });

  test('answers 401 to a forged cookie', async () => {
    const h = await createHarness();
    const res = await h.call('GET', '/api/operator/setup', undefined, { headers: { cookie: 'operator_session=forged.value' } });
    assert.equal(res.status, 401);
  });

  test('returns the setup for the operator', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup');
    assert.equal(res.status, 200);
    const setup = setupOf(res);
    assert.deepEqual(
      setup.items.map((i) => i.id),
      ['key', 'brand', 'campaign', 'us_number', 'webhook', 'webhook_secret', 'sandbox'],
    );
    assert.equal(setup.canCreateTenants, true);
    assert.equal(setup.canRegisterUsNumbers, true);
    assert.equal(setup.organizationName, 'Northwind Messaging');
    assert.equal(setup.checkedAt, new Date(h.clock.ms).toISOString());
  });

  test('uses the request origin for the webhook address', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup', undefined, { url: 'http://localhost:3000' });
    assert.equal(setupOf(res).webhookAddress, 'http://localhost:3000/webhooks/sent');
    assert.equal(setupOf(res).items.find((i) => i.id === 'webhook')?.state, 'blocked');
  });

  test('ignores forwarding headers unless TRUST_PROXY is set', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup', undefined, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'evil.example.com' } });
    assert.equal(setupOf(res).webhookAddress, 'http://localhost/webhooks/sent');
  });

  test('reads x-forwarded-proto and the host when TRUST_PROXY is set', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup', undefined, { headers: { 'x-forwarded-proto': 'https', 'x-forwarded-host': 'app.example.com' } });
    assert.equal(setupOf(res).webhookAddress, 'https://app.example.com/webhooks/sent');
  });

  test('falls back to the host header behind a trusted proxy', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup', undefined, { headers: { 'x-forwarded-proto': 'https', host: 'app.example.com' } });
    assert.equal(setupOf(res).webhookAddress, 'https://app.example.com/webhooks/sent');
  });

  test('ignores a malformed forwarded host', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup', undefined, { headers: { 'x-forwarded-host': 'a.example.com/path?x=1' } });
    assert.equal(setupOf(res).webhookAddress, 'http://localhost/webhooks/sent');
  });

  test('PUBLIC_BASE_URL wins over the request and over forwarding headers', async () => {
    const h = await createHarness({ env: { PUBLIC_BASE_URL: 'https://platform.example.com/', TRUST_PROXY: '1' } });
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup', undefined, { headers: { 'x-forwarded-host': 'other.example.com' } });
    assert.equal(setupOf(res).webhookAddress, 'https://platform.example.com/webhooks/sent');
  });

  test('the webhook item is done when Sent holds a webhook for the address', async () => {
    const h = await createHarness({ env: { PUBLIC_BASE_URL: 'https://platform.example.com' } });
    h.sent.webhooks = [{ url: 'https://platform.example.com/webhooks/sent', eventTypes: ['message'], inheritable: true, active: true }];
    const operator = await h.signInOperator();
    assert.equal(setupOf(await operator.call('GET', '/api/operator/setup')).items.find((i) => i.id === 'webhook')?.state, 'done');
  });

  test('is cached for 60 seconds', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    await operator.call('GET', '/api/operator/setup');
    await operator.call('GET', '/api/operator/setup');
    assert.equal(orgCalls(h).length, 3);
    h.clock.advance(PLATFORM_SETUP_TTL_MS);
    await operator.call('GET', '/api/operator/setup');
    assert.equal(orgCalls(h).length, 6);
  });

  test('makes only organization calls, never with a profile id', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    await operator.call('GET', '/api/operator/setup');
    assert.ok(h.sent.calls.every((call) => call.scope === 'organization' && call.profileId === null));
  });

  test('turns a failed Sent read into a pending item, still answering 200', async () => {
    const h = await createHarness();
    h.sent.failAlways('listWebhooks');
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup');
    assert.equal(res.status, 200);
    assert.deepEqual(setupOf(res).unread, ['webhook']);
  });

  test('makes no Sent call in sandbox mode', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup');
    assert.equal(res.status, 200);
    assert.equal(h.sent.calls.length, 0);
    assert.equal(setupOf(res).items.length, 1);
    assert.match(setupOf(res).note ?? '', /Sandbox mode is on/);
  });

  test('reports a missing webhook secret as blocked', async () => {
    const h = await createHarness({ env: { SENT_DM_WEBHOOK_SECRET: '' } });
    const operator = await h.signInOperator();
    const setup = setupOf(await operator.call('GET', '/api/operator/setup'));
    assert.equal(setup.items.find((i) => i.id === 'webhook_secret')?.state, 'blocked');
    assert.equal(setup.canCreateTenants, false);
  });

  test('reports an organization without a campaign', async () => {
    const h = await createHarness();
    h.sent.organizationState = { sms: [{ ...(readyOrganizationChannels().sms?.[0] ?? {}), compliance: { brand: { legal_name: 'Northwind' }, campaign: null, campaigns: [] } }] };
    const operator = await h.signInOperator();
    const setup = setupOf(await operator.call('GET', '/api/operator/setup'));
    assert.equal(setup.items.find((i) => i.id === 'campaign')?.state, 'blocked');
    assert.equal(setup.canRegisterUsNumbers, false);
    assert.equal(setup.canCreateTenants, true);
  });

  test('never contains the webhook secret or the organization key', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/setup');
    assert.ok(!res.text.includes(WEBHOOK_SECRET));
    assert.ok(!res.text.includes('test-org-key'));
  });

  test('sends no-store so a proxy does not keep it', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('GET', '/api/operator/setup')).headers.get('cache-control'), 'no-store');
  });

  test('a trailing slash is accepted', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('GET', '/api/operator/setup/')).status, 200);
  });

  test('other methods are not routed', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('POST', '/api/operator/setup', {})).status, 404);
    assert.equal((await operator.call('DELETE', '/api/operator/setup')).status, 404);
  });
});

describe('POST /api/operator/setup/refresh', () => {
  test('answers 401 without a session', async () => {
    const h = await createHarness();
    const res = await h.call('POST', '/api/operator/setup/refresh', {});
    assert.equal(res.status, 401);
    assert.equal(h.sent.calls.length, 0);
  });

  test('refuses a tenant session', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('POST', '/api/operator/setup/refresh', {})).status, 401);
  });

  test('refuses a request from another origin with the CSRF answer', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('POST', '/api/operator/setup/refresh', {}, { origin: 'https://evil.example.com' });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'csrf');
    assert.equal(h.sent.calls.length, 0);
  });

  test('refuses a body that is not JSON', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('POST', '/api/operator/setup/refresh', 'x=1', { contentType: 'application/x-www-form-urlencoded' });
    assert.equal(res.status, 403);
    assert.equal(res.body.code, 'csrf');
  });

  test('refuses a request without a content type', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('POST', '/api/operator/setup/refresh', {}, { contentType: null })).status, 403);
  });

  test('accepts a request from the same origin', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('POST', '/api/operator/setup/refresh', {}, { origin: 'http://localhost' })).status, 200);
  });

  test('reads from Sent again even inside the cache window', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    await operator.call('GET', '/api/operator/setup');
    const res = await operator.call('POST', '/api/operator/setup/refresh', {});
    assert.equal(res.status, 200);
    assert.equal(orgCalls(h).length, 6);
  });

  test('shows a change at Sent at once', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal(setupOf(await operator.call('GET', '/api/operator/setup')).items.find((i) => i.id === 'brand')?.state, 'done');
    h.sent.organizationState = noSenderChannels();
    assert.equal(setupOf(await operator.call('GET', '/api/operator/setup')).items.find((i) => i.id === 'brand')?.state, 'done');
    const fresh = setupOf(await operator.call('POST', '/api/operator/setup/refresh', {}));
    assert.equal(fresh.items.find((i) => i.id === 'brand')?.state, 'blocked');
    assert.equal(fresh.canCreateTenants, false);
  });

  test('the refreshed answer is served by the next read', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    h.sent.organizationState = noSenderChannels();
    await operator.call('POST', '/api/operator/setup/refresh', {});
    const calls = orgCalls(h).length;
    assert.equal(setupOf(await operator.call('GET', '/api/operator/setup')).canCreateTenants, false);
    assert.equal(orgCalls(h).length, calls);
  });

  test('a failed read does not make the refresh fail', async () => {
    const h = await createHarness();
    h.sent.failAlways('me');
    const operator = await h.signInOperator();
    const res = await operator.call('POST', '/api/operator/setup/refresh', {});
    assert.equal(res.status, 200);
    assert.deepEqual(setupOf(res).unread, ['key']);
  });

  test('a GET on the refresh path is not routed', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('GET', '/api/operator/setup/refresh')).status, 404);
  });
});

describe('creating a tenant when the organization has nothing to inherit', () => {
  test('Sent refusing the brand shows the Platform setup fix', async () => {
    const { sentError } = await import('./helpers');
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(400, 'VALIDATION_001', 'Your organization has no brand to inherit'));
    const res = await h.createTenant({ usNumber: true });
    assert.equal(res.body.fix, 'The organization has no registered brand or campaign to inherit. Open Platform setup for the exact steps.');
    assert.match(res.body.error, /no brand to inherit/);
  });

  test('another refusal keeps its own text and gets no such fix', async () => {
    const { sentError } = await import('./helpers');
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(400, 'VALIDATION_001', 'Invalid body', { short_name: ['bad'] }));
    const res = await h.createTenant();
    assert.equal(res.body.fix, undefined);
  });
});
