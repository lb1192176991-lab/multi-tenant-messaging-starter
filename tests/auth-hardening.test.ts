import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { StartupError } from '../src/bootstrap';
import { handle } from '../src/next-handler';
import { createHarness, OPERATOR_PASSWORD, type Res } from './helpers';

const proxied = (address: string) => ({ headers: { 'x-forwarded-for': address } });
const count = (results: Res[], status: number) => results.filter((r) => r.status === status).length;

describe('sign in counts attempts before the slow work', () => {
  test('parallel wrong operator passwords: only five are checked, the rest get 429', async () => {
    const h = await createHarness();
    const anon = h.actor();
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => anon.call('POST', '/api/operator/login', { password: `wrong-${i}` })));
    assert.equal(count(results, 401), 5);
    assert.equal(count(results, 429), 20);
    assert.equal((await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD })).status, 429);
  });

  test('parallel wrong tenant passwords for one email: only five reach the password check', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    let lookups = 0;
    const original = h.store.getUserByEmail.bind(h.store);
    h.store.getUserByEmail = async (email) => {
      lookups++;
      return original(email);
    };
    const anon = h.actor();
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => anon.call('POST', '/api/tenant/login', { email: tenant.email, password: `wrong-${i}` })));
    assert.equal(lookups, 5);
    assert.equal(count(results, 401), 5);
    assert.equal(count(results, 429), 20);
  });

  test('parallel wrong tenant passwords across many emails from one known address: only five are checked', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    let lookups = 0;
    const original = h.store.getUserByEmail.bind(h.store);
    h.store.getUserByEmail = async (email) => {
      lookups++;
      return original(email);
    };
    const anon = h.actor();
    const results = await Promise.all(Array.from({ length: 25 }, (_, i) => anon.call('POST', '/api/tenant/login', { email: `nobody${i}@example.com`, password: 'wrong-password' }, proxied('198.51.100.7'))));
    assert.equal(lookups, 5);
    assert.equal(count(results, 401), 5);
    assert.equal(count(results, 429), 20);
  });

  test('parallel wrong current passwords on a password change: only five are checked', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const results = await Promise.all(Array.from({ length: 25 }, () => tenant.call('POST', '/api/tenant/password', { current: 'wrong-password', next: 'a-new-password-1' })));
    assert.equal(count(results, 400), 5);
    assert.equal(count(results, 429), 20);
    assert.equal((await tenant.call('POST', '/api/tenant/password', { current: tenant.password, next: 'a-new-password-1' })).status, 429);
  });

  test('successful sign ins from one address do not use up its allowance', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    const tenant = await h.tenant();
    for (let i = 0; i < 12; i++) {
      assert.equal((await h.actor().call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, proxied('198.51.100.7'))).status, 200, `sign in ${i}`);
    }
  });
});

describe('no client address', () => {
  test('without TRUST_PROXY failures for other emails do not lock a valid sign in, but the operator limit still holds', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 8; i++) await anon.call('POST', '/api/tenant/login', { email: `nobody${i}@example.com`, password: 'wrong-password' });
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password })).status, 200);
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/operator/login', { password: `wrong-${i}` });
    assert.equal((await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD })).status, 429);
  });

  test('the per email limit still holds without an address', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: 'wrong-password' });
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password })).status, 429);
  });

  test('a trusted proxy header with fewer entries than hops is treated as no address', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '2' } });
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 8; i++) await anon.call('POST', '/api/tenant/login', { email: `nobody${i}@example.com`, password: 'wrong-password' }, proxied('198.51.100.7'));
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, proxied('198.51.100.7'))).status, 200);
  });
});

describe('sessions are bound to the credentials', () => {
  test('a cookie from before an operator password reset is refused, a new sign in works', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const old = tenant.jar.clone();
    assert.equal((await tenant.call('GET', '/api/tenant/me', undefined, { jar: old })).status, 200);
    const operator = await h.signInOperator();
    const reset = await operator.call('POST', `/api/operator/tenants/${tenant.id}/reset-password`);
    assert.equal(reset.status, 200);
    assert.equal((await tenant.call('GET', '/api/tenant/me', undefined, { jar: old })).status, 401);
    assert.equal((await tenant.call('GET', '/api/tenant/me', undefined, { jar: tenant.jar })).status, 401);
    const again = h.actor();
    assert.equal((await again.call('POST', '/api/tenant/login', { email: tenant.email, password: reset.body.ownerPassword })).status, 200);
    assert.equal((await again.call('GET', '/api/tenant/me')).status, 200);
  });

  test('a password change ends older cookies and keeps the current session signed in', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const other = h.actor();
    await other.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password });
    assert.equal((await other.call('GET', '/api/tenant/me')).status, 200);
    const change = await tenant.call('POST', '/api/tenant/password', { current: tenant.password, next: 'a-new-password-1' });
    assert.equal(change.status, 200);
    assert.match(change.headers.get('set-cookie') ?? '', /^tenant_session=/);
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 200);
    assert.equal((await other.call('GET', '/api/tenant/me')).status, 401);
  });

  test('an operator cookie is refused once the operator password changes', async () => {
    const before = await createHarness();
    const operator = await before.signInOperator();
    assert.equal((await operator.call('GET', '/api/operator/tenants')).status, 200);
    const after = await createHarness({ env: { OPERATOR_PASSWORD: 'a-rotated-operator-password' } });
    assert.equal((await after.call('GET', '/api/operator/tenants', undefined, { jar: operator.jar })).status, 401);
    assert.equal((await after.call('GET', '/api/operator/session', undefined, { jar: operator.jar })).body.signedIn, false);
  });

  test('logout clears the cookie in the browser', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/logout');
    assert.match(res.headers.get('set-cookie') ?? '', /^tenant_session=; .*Max-Age=0/);
  });
});

describe('runtime start failure', () => {
  test('the client gets a generic 500 and the detail stays in the server log', async (t) => {
    const logged: unknown[] = [];
    t.mock.method(console, 'error', (...args: unknown[]) => void logged.push(...args));
    const store = globalThis as typeof globalThis & { __messagingRuntime?: Promise<never> };
    const failure = Promise.reject(new StartupError('Cannot open the database at postgres://svc_user@db.internal: password authentication failed for user "svc_user"'));
    failure.catch(() => undefined);
    store.__messagingRuntime = failure;
    try {
      const res = await handle(new Request('http://localhost/healthz'));
      assert.equal(res.status, 500);
      const text = await res.text();
      assert.deepEqual(JSON.parse(text), { error: 'The server could not handle the request.' });
      assert.ok(!text.includes('svc_user') && !text.includes('db.internal'));
      assert.ok(String(logged[0]).includes('svc_user'));
    } finally {
      store.__messagingRuntime = undefined;
    }
  });
});

describe('webhook body cap', () => {
  test('a chunked body past the limit is refused with 413 while streaming', async () => {
    const h = await createHarness();
    let pulled = 0;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (pulled === 10) return controller.close();
          pulled++;
          controller.enqueue(new TextEncoder().encode('a'.repeat(50_000)));
        },
      },
      { highWaterMark: 0 },
    );
    const res = await h.api(new Request('http://localhost/webhooks/sent', { method: 'POST', body: stream, duplex: 'half' } as RequestInit));
    assert.equal(res.status, 413);
    assert.ok(pulled <= 3, `pulled ${pulled}`);
  });
});
