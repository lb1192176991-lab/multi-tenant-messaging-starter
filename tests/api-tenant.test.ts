import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { ContactView, Readiness, TenantMe } from '../lib/client/types';
import { createHarness, noSenderChannels } from './helpers';

describe('tenant authentication', () => {
  const routes: [string, string, unknown?][] = [
    ['GET', '/api/tenant/me'],
    ['POST', '/api/tenant/password', { current: 'a', next: 'b' }],
    ['GET', '/api/tenant/contacts'],
    ['POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100222' }],
    ['DELETE', '/api/tenant/contacts/c1'],
    ['POST', '/api/tenant/messages', { phones: ['+15550100222'], text: 'Hello' }],
    ['GET', '/api/tenant/messages'],
    ['GET', '/api/tenant/readiness'],
    ['GET', '/api/tenant/usage'],
    ['GET', '/api/tenant/templates'],
    ['POST', '/api/tenant/templates', { name: 'reminder_one', body: 'Hello {{name}} and welcome to the shop today.' }],
  ];

  test('every tenant route answers 401 without a session', async () => {
    const h = await createHarness();
    for (const [method, path, body] of routes) {
      const res = await h.call(method, path, body ?? undefined);
      assert.equal(res.status, 401, `${method} ${path}`);
      assert.deepEqual(res.body, { error: 'Sign in required.' });
    }
    assert.equal(h.sent.calls.length, 0);
  });

  test('the owner signs in with the generated password and gets a cookie', async () => {
    const h = await createHarness();
    const created = await h.createTenant();
    const res = await h.call('POST', '/api/tenant/login', { email: created.body.tenant.ownerEmail, password: created.body.ownerPassword });
    assert.deepEqual([res.status, res.body], [200, { ok: true }]);
    assert.match(res.headers.getSetCookie()[0] ?? '', /^tenant_session=id\d+\.id\d+\.\d+\./);
  });

  test('a wrong password answers 401 with no cookie', async () => {
    const h = await createHarness();
    const created = await h.createTenant();
    const res = await h.call('POST', '/api/tenant/login', { email: created.body.tenant.ownerEmail, password: 'wrong-password' });
    assert.equal(res.status, 401);
    assert.deepEqual(res.headers.getSetCookie(), []);
  });

  test('a signed out session is refused afterwards', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('POST', '/api/tenant/logout', {})).status, 200);
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 401);
  });
});

describe('me', () => {
  test('returns the tenant, the user, the sandbox flag and the platform name', async () => {
    const h = await createHarness({ env: { PLATFORM_NAME: 'Harbor Platform' } });
    const tenant = await h.tenant({ name: 'Lakeside Fitness', shortName: 'Lakeside' });
    const body: TenantMe = (await tenant.call('GET', '/api/tenant/me')).body;
    assert.deepEqual(body, {
      tenant: { id: tenant.id, name: 'Lakeside Fitness', shortName: 'Lakeside', status: 'ready' },
      user: { id: 'id2', email: tenant.email },
      sandbox: false,
      platformName: 'Harbor Platform',
    });
  });

  test('reports the status as it changes', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = noSenderChannels();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('GET', '/api/tenant/me')).body.tenant.status, 'needs_attention');
  });
});

describe('contacts', () => {
  test('are listed empty at first', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.deepEqual((await tenant.call('GET', '/api/tenant/contacts')).body, { contacts: [] });
  });

  test('creating one answers 201 with the view and lists it', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100222' });
    const view: ContactView = res.body;
    assert.equal(res.status, 201);
    assert.deepEqual(Object.keys(view).sort(), ['createdAt', 'id', 'name', 'phone']);
    assert.equal(view.name, 'Dana Lee');
    const list = await tenant.call('GET', '/api/tenant/contacts');
    assert.deepEqual(list.body.contacts, [view]);
  });

  test('a phone is normalized from common punctuation', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+1 (555) 010-0222' });
    assert.equal(res.body.phone, '+15550100222');
  });

  test('a duplicate phone answers 409', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100222' });
    const res = await tenant.call('POST', '/api/tenant/contacts', { name: 'Someone Else', phone: '+1 555 010 0222' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'phone_taken');
  });

  const invalid: [string, Record<string, unknown>][] = [
    ['a blank name', { name: '  ', phone: '+15550100222' }],
    ['a name over 60 characters', { name: 'a'.repeat(61), phone: '+15550100222' }],
    ['a name with a control character', { name: 'Dana\u0000Lee', phone: '+15550100222' }],
    ['no name', { phone: '+15550100222' }],
    ['a phone without a country code', { name: 'Dana Lee', phone: '5550100222' }],
    ['a phone with letters', { name: 'Dana Lee', phone: '+1555CALLNOW' }],
    ['no phone', { name: 'Dana Lee' }],
    ['a phone that is not a string', { name: 'Dana Lee', phone: 15550100222 }],
  ];
  for (const [label, body] of invalid) {
    test(`rejects ${label} with 400`, async () => {
      const h = await createHarness();
      const tenant = await h.tenant();
      assert.equal((await tenant.call('POST', '/api/tenant/contacts', body)).status, 400);
      assert.equal((await tenant.call('GET', '/api/tenant/contacts')).body.contacts.length, 0);
    });
  }

  test('deleting removes it and a second delete is 404', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const created = await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100222' });
    const first = await tenant.call('DELETE', `/api/tenant/contacts/${created.body.id}`);
    assert.deepEqual([first.status, first.body], [200, { ok: true }]);
    assert.equal((await tenant.call('DELETE', `/api/tenant/contacts/${created.body.id}`)).status, 404);
    assert.equal((await tenant.call('GET', '/api/tenant/contacts')).body.contacts.length, 0);
  });

  test('a deleted contact keeps its messages, without a name', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const created = await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100222' });
    await tenant.call('POST', '/api/tenant/messages', { contactIds: [created.body.id], text: 'Hello' });
    await tenant.call('DELETE', `/api/tenant/contacts/${created.body.id}`);
    const log = await tenant.call('GET', '/api/tenant/messages');
    assert.equal(log.body.items.length, 1);
    assert.equal(log.body.items[0].contactName, null);
    assert.equal(log.body.items[0].phone, '+15550100222');
  });

  test('an id with encoded characters is looked up as given', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('DELETE', '/api/tenant/contacts/%E0%A4%A')).status, 404);
    assert.equal((await tenant.call('DELETE', '/api/tenant/contacts/a%2Fb')).status, 404);
  });
});

describe('password', () => {
  test('changes the password: the new one signs in and the old one does not', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/password', { current: tenant.password, next: 'a-better-password-1' });
    assert.deepEqual([res.status, res.body], [200, { ok: true }]);
    const fresh = h.actor();
    assert.equal((await fresh.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password })).status, 401);
    assert.equal((await fresh.call('POST', '/api/tenant/login', { email: tenant.email, password: 'a-better-password-1' })).status, 200);
  });

  test('a wrong current password is refused and nothing changes', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/password', { current: 'not-the-password', next: 'a-better-password-1' });
    assert.equal(res.status, 400);
    assert.equal((await h.actor().call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password })).status, 200);
  });

  test('a new password under 10 characters is refused', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/password', { current: tenant.password, next: 'short-pw' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /10 to 200 characters/);
  });

  test('exactly 10 characters is allowed and missing fields are a 400', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('POST', '/api/tenant/password', { current: tenant.password })).status, 400);
    assert.equal((await tenant.call('POST', '/api/tenant/password', { current: tenant.password, next: '1234567890' })).status, 200);
  });
});

describe('readiness', () => {
  test('returns the checklist and caches it for 60 seconds', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const first = await tenant.call('GET', '/api/tenant/readiness');
    const readiness: Readiness = first.body;
    assert.equal(first.status, 200);
    assert.equal(readiness.canSendHome, true);
    assert.equal(readiness.items.length, 6);
    const before = h.sent.of('channels').length;
    await tenant.call('GET', '/api/tenant/readiness');
    assert.equal(h.sent.of('channels').length, before);
    h.clock.advance(61_000);
    await tenant.call('GET', '/api/tenant/readiness');
    assert.equal(h.sent.of('channels').length, before + 1);
  });

  test('shows the exact next step for a missing sender', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = noSenderChannels();
    const tenant = await h.tenant();
    const readiness: Readiness = (await tenant.call('GET', '/api/tenant/readiness')).body;
    const sender = readiness.items.find((i) => i.id === 'sender');
    assert.equal(sender?.state, 'blocked');
    assert.match(sender?.fix ?? '', /POST \/v3\/channels\/sms/);
  });

  test('tenants have no refresh route', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('POST', '/api/tenant/readiness/refresh', {})).status, 404);
  });

  test('a Sent failure while reading is explained', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.clock.advance(61_000);
    h.sent.failNext('channels');
    const res = await tenant.call('GET', '/api/tenant/readiness');
    assert.equal(res.status, 502);
    assert.ok(res.body.error);
  });

  test('a tenant whose profile was never created gets 409', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile');
    const failed = await h.createTenant();
    const operator = await h.signInOperator();
    const reset = await operator.call('POST', `/api/operator/tenants/${failed.body.tenant.id}/reset-password`, {});
    const owner = h.actor();
    await owner.call('POST', '/api/tenant/login', { email: failed.body.tenant.ownerEmail, password: reset.body.ownerPassword });
    const res = await owner.call('GET', '/api/tenant/readiness');
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'not_provisioned');
  });
});

describe('unknown tenant routes', () => {
  test('answer 404 once signed in', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('GET', '/api/tenant/nope')).status, 404);
    assert.equal((await tenant.call('DELETE', '/api/tenant/messages')).status, 404);
    assert.equal((await tenant.call('GET', '/api/tenant/contacts/c1')).status, 404);
  });
});
