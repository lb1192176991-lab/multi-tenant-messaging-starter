import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createHarness, type Harness, type TenantActor } from './helpers';

interface Pair {
  h: Harness;
  a: TenantActor;
  b: TenantActor;
  contactA: { id: string; phone: string };
  contactB: { id: string; phone: string };
}

async function pair(env: Record<string, string> = {}): Promise<Pair> {
  const h = await createHarness({ env });
  const a = await h.tenant();
  const b = await h.tenant();
  const contactA = (await a.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100201' })).body;
  const contactB = (await b.call('POST', '/api/tenant/contacts', { name: 'Evan Park', phone: '+15550100202' })).body;
  return { h, a, b, contactA, contactB };
}

describe('contact ids', () => {
  test("deleting another tenant's contact by URL answers 404 with the same body as a missing id", async () => {
    const { a, contactB } = await pair();
    const foreign = await a.call('DELETE', `/api/tenant/contacts/${contactB.id}`);
    const missing = await a.call('DELETE', '/api/tenant/contacts/does-not-exist');
    assert.equal(foreign.status, 404);
    assert.equal(missing.status, 404);
    assert.equal(foreign.text, missing.text);
  });

  test("the other tenant's contact survives the attempt", async () => {
    const { a, b, contactB } = await pair();
    await a.call('DELETE', `/api/tenant/contacts/${contactB.id}`);
    const list = await b.call('GET', '/api/tenant/contacts');
    assert.deepEqual(list.body.contacts.map((c: { id: string }) => c.id), [contactB.id]);
  });

  test("sending to another tenant's contact id in the body answers 404 with the same body as a missing id", async () => {
    const { h, a, contactB } = await pair();
    const foreign = await a.call('POST', '/api/tenant/messages', { contactIds: [contactB.id], text: 'Hello' });
    const missing = await a.call('POST', '/api/tenant/messages', { contactIds: ['does-not-exist'], text: 'Hello' });
    assert.equal(foreign.status, 404);
    assert.equal(foreign.text, missing.text);
    assert.equal(h.sent.of('send').length, 0);
  });

  test('one foreign id in a list fails the whole request and nothing is sent', async () => {
    const { h, a, contactA, contactB } = await pair();
    const res = await a.call('POST', '/api/tenant/messages', { contactIds: [contactA.id, contactB.id], text: 'Hello' });
    assert.equal(res.status, 404);
    assert.equal(h.sent.of('send').length, 0);
    assert.equal((await h.store.listMessages(a.id, { limit: 10 })).length, 0);
  });

  test("a contact of tenant B is never used for tenant A's send", async () => {
    const { h, a, b, contactB } = await pair();
    const res = await a.call('POST', '/api/tenant/messages', { phones: [contactB.phone], text: 'Hello' });
    assert.equal(res.status, 202);
    assert.equal(res.body.messages[0].contactName, null);
    const row = await h.store.getMessage(a.id, res.body.messages[0].id);
    assert.equal(row?.contactId, null);
    assert.equal(h.sent.of('send')[0]?.profileId, a.profileId);
    assert.equal((await h.store.listMessages(b.id, { limit: 10 })).length, 0);
  });

  test("the contact list never includes another tenant's contacts", async () => {
    const { a, contactA } = await pair();
    const list = await a.call('GET', '/api/tenant/contacts');
    assert.deepEqual(list.body.contacts.map((c: { id: string }) => c.id), [contactA.id]);
  });

  test('two tenants can hold the same phone number as a contact', async () => {
    const { a, b } = await pair();
    const one = await a.call('POST', '/api/tenant/contacts', { name: 'Shared Person', phone: '+15550100300' });
    const two = await b.call('POST', '/api/tenant/contacts', { name: 'Shared Person', phone: '+15550100300' });
    assert.equal(one.status, 201);
    assert.equal(two.status, 201);
    assert.notEqual(one.body.id, two.body.id);
  });
});

describe('message ids and the log', () => {
  test("the log of tenant A never includes tenant B's messages", async () => {
    const { h, a, b } = await pair();
    const mine = await h.sendText(a, '+15550100311', 'from A');
    await h.sendText(b, '+15550100312', 'from B');
    const log = await a.call('GET', '/api/tenant/messages');
    assert.deepEqual(log.body.items.map((m: { id: string }) => m.id), [mine.id]);
  });

  test("a cursor taken from tenant B's log gives tenant A only its own rows", async () => {
    const { h, a, b } = await pair();
    for (let i = 0; i < 3; i++) {
      await h.sendText(a, `+1555010032${i}`, `A ${i}`);
      await h.sendText(b, `+1555010033${i}`, `B ${i}`);
    }
    const bPage = await b.call('GET', '/api/tenant/messages?limit=1');
    const aPage = await a.call('GET', `/api/tenant/messages?limit=10&cursor=${bPage.body.nextCursor}`);
    assert.equal(aPage.status, 200);
    for (const item of aPage.body.items) assert.match(item.body, /^A /);
  });

  test("a status update for tenant B's Sent id sent under tenant A's profile never reaches B", async () => {
    const { h, a, b } = await pair();
    const view = await h.sendText(b);
    const sentId = (await h.store.getMessage(b.id, view.id))?.sentMessageId as string;
    await h.webhook(h.statusEvent(a.profileId, sentId, 'failed', { reason_code: 'DELIVERY_007', reason: 'x' }));
    assert.equal((await b.call('GET', '/api/tenant/messages')).body.items[0].status, 'queued');
  });

  test("usage of tenant A excludes tenant B's messages", async () => {
    const { h, a, b } = await pair();
    await h.sendText(a);
    await h.sendText(b, '+15550100341');
    await h.sendText(b, '+15550100342');
    const usage = await a.call('GET', '/api/tenant/usage');
    assert.equal(usage.body.totals.sent, 1);
  });
});

describe('the tenant comes only from the session', () => {
  test('a tenant id in the query or the body is ignored on every route', async () => {
    const { h, a, b } = await pair();
    const ids = `tenantId=${b.id}`;
    const me = await a.call('GET', `/api/tenant/me?${ids}`);
    assert.equal(me.body.tenant.id, a.id);
    const contacts = await a.call('GET', `/api/tenant/contacts?${ids}`);
    assert.equal(contacts.body.contacts.length, 1);
    const created = await a.call('POST', '/api/tenant/contacts', { name: 'New Person', phone: '+15550100350', tenantId: b.id });
    assert.equal(created.status, 201);
    assert.equal((await h.store.getContacts(a.id, [created.body.id])).length, 1);
    assert.equal((await h.store.getContacts(b.id, [created.body.id])).length, 0);
    h.clock.advance(61_000);
    const readiness = await a.call('GET', `/api/tenant/readiness?${ids}&profileId=${b.profileId}`);
    assert.equal(readiness.status, 200);
    assert.equal(h.sent.of('channels')[h.sent.of('channels').length - 1]?.profileId, a.profileId);
  });

  test('a session cookie whose tenant id was swapped is refused', async () => {
    const { a, b } = await pair();
    const cookie = a.jar.get('tenant_session') as string;
    const [, userId, expires, signature] = cookie.split('.') as [string, string, string, string];
    const forged = a.jar.clone();
    forged.set('tenant_session', [b.id, userId, expires, signature].join('.'));
    const res = await a.call('GET', '/api/tenant/me', undefined, { jar: forged });
    assert.equal(res.status, 401);
  });

  test("a session of tenant A cannot be used with tenant B's user id", async () => {
    const { h, a, b } = await pair();
    const bUser = (await h.store.listUsers(b.id))[0];
    const cookie = a.jar.get('tenant_session') as string;
    const [tenantId, , expires, signature] = cookie.split('.') as [string, string, string, string];
    const forged = a.jar.clone();
    forged.set('tenant_session', [tenantId, bUser?.id, expires, signature].join('.'));
    assert.equal((await a.call('GET', '/api/tenant/me', undefined, { jar: forged })).status, 401);
  });

  test('deleting tenant A ends its session and leaves tenant B signed in', async () => {
    const { h, a, b } = await pair();
    const operator = await h.signInOperator();
    await operator.call('DELETE', `/api/operator/tenants/${a.id}`);
    assert.equal((await a.call('GET', '/api/tenant/me')).status, 401);
    assert.equal((await b.call('GET', '/api/tenant/me')).status, 200);
  });

  test("changing tenant A's password does not change tenant B's", async () => {
    const { a, b, h } = await pair();
    await a.call('POST', '/api/tenant/password', { current: a.password, next: 'a-new-password-1' });
    const login = await h.actor().call('POST', '/api/tenant/login', { email: b.email, password: b.password });
    assert.equal(login.status, 200);
  });

  test('every Sent call for tenant A names tenant A profile', async () => {
    const { h, a, b } = await pair();
    h.sent.calls.length = 0;
    await h.sendText(a);
    await a.call('GET', '/api/tenant/readiness');
    for (const call of h.sent.calls) assert.equal(call.profileId, a.profileId);
    assert.notEqual(a.profileId, b.profileId);
  });
});

describe('roles', () => {
  test('a tenant session cannot reach any operator route', async () => {
    const { a } = await pair();
    const routes: [string, string, unknown?][] = [
      ['GET', '/api/operator/tenants'],
      ['POST', '/api/operator/tenants', { name: 'Hacked Business' }],
      ['GET', `/api/operator/tenants/${a.id}`],
      ['POST', `/api/operator/tenants/${a.id}/refresh`, {}],
      ['POST', `/api/operator/tenants/${a.id}/retry`, {}],
      ['POST', `/api/operator/tenants/${a.id}/reset-password`, {}],
      ['DELETE', `/api/operator/tenants/${a.id}`],
    ];
    for (const [method, path, body] of routes) {
      const res = await a.call(method, path, body ?? undefined);
      assert.equal(res.status, 401, `${method} ${path}`);
    }
    assert.equal((await a.call('GET', '/api/operator/session')).body.signedIn, false);
  });

  test('an operator session cannot reach any tenant route', async () => {
    const { h, contactA } = await pair();
    const operator = await h.signInOperator();
    const routes: [string, string, unknown?][] = [
      ['GET', '/api/tenant/me'],
      ['GET', '/api/tenant/contacts'],
      ['POST', '/api/tenant/contacts', { name: 'X Y', phone: '+15550100399' }],
      ['DELETE', `/api/tenant/contacts/${contactA.id}`],
      ['POST', '/api/tenant/messages', { phones: ['+15550100399'], text: 'Hello' }],
      ['GET', '/api/tenant/messages'],
      ['GET', '/api/tenant/readiness'],
      ['GET', '/api/tenant/usage'],
      ['GET', '/api/tenant/templates'],
      ['POST', '/api/tenant/templates', { name: 'reminder_one', body: 'Hello {{name}} and welcome to the shop today.' }],
      ['POST', '/api/tenant/password', { current: 'x', next: 'long-enough-1' }],
    ];
    for (const [method, path, body] of routes) {
      const res = await operator.call(method, path, body ?? undefined);
      assert.equal(res.status, 401, `${method} ${path}`);
    }
    assert.equal(h.sent.of('send').length, 0);
  });

  test("the operator's cookie is not a valid tenant cookie and the reverse", async () => {
    const { h, a } = await pair();
    const operator = await h.signInOperator();
    const swapped = a.jar.clone();
    swapped.set('operator_session', a.jar.get('tenant_session') as string);
    assert.equal((await a.call('GET', '/api/operator/session', undefined, { jar: swapped })).body.signedIn, false);
    const other = operator.jar.clone();
    other.set('tenant_session', operator.jar.get('operator_session') as string);
    assert.equal((await operator.call('GET', '/api/tenant/me', undefined, { jar: other })).status, 401);
  });
});
