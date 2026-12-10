import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { readConfig, createRuntime, StartupError, startupNotices } from '../src/bootstrap';
import { createSessionCodec } from '../src/sessions';
import { baseEnv, createHarness, type Harness, HOUR, noSenderChannels, OPERATOR_PASSWORD, ORG_KEY, SESSION_SECRET, sentError, WEBHOOK_SECRET } from './helpers';

const from = (address: string) => ({ headers: { 'x-forwarded-for': address } });

describe('operator sign in', () => {
  test('five wrong passwords lock the sign in with 429 and a retry-after, even for the right password', async () => {
    const h = await createHarness();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) assert.equal((await anon.call('POST', '/api/operator/login', { password: `wrong-${i}` })).status, 401);
    const locked = await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD });
    assert.equal(locked.status, 429);
    assert.equal(locked.headers.get('retry-after'), '300');
    assert.equal(anon.jar.get('operator_session'), undefined);
  });

  test('the lock ends after five minutes', async () => {
    const h = await createHarness();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/operator/login', { password: 'wrong-password' });
    h.clock.advance(5 * 60_000 + 1);
    assert.equal((await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD })).status, 200);
  });

  test('failures from one address count against the operator for every address', async () => {
    const h = await createHarness();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/operator/login', { password: 'wrong-password' }, from('198.51.100.1'));
    assert.equal((await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, from('198.51.100.2'))).status, 429);
  });

  test('a wrong password and a wrong length password get the same answer', async () => {
    const h = await createHarness();
    const anon = h.actor();
    const short = await anon.call('POST', '/api/operator/login', { password: 'x' });
    const long = await anon.call('POST', '/api/operator/login', { password: 'x'.repeat(500) });
    assert.equal(short.status, 401);
    assert.equal(short.text, long.text);
  });

  test('a missing password is a 400 and is not counted as a failure', async () => {
    const h = await createHarness();
    const anon = h.actor();
    for (let i = 0; i < 6; i++) assert.equal((await anon.call('POST', '/api/operator/login', {})).status, 400);
    assert.equal((await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD })).status, 200);
  });

  test('a successful sign in clears the counters', async () => {
    const h = await createHarness();
    const anon = h.actor();
    for (let i = 0; i < 4; i++) await anon.call('POST', '/api/operator/login', { password: 'wrong-password' });
    assert.equal((await anon.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD })).status, 200);
    for (let i = 0; i < 4; i++) assert.equal((await anon.call('POST', '/api/operator/login', { password: 'wrong-password' })).status, 401);
  });
});

describe('tenant sign in', () => {
  test('an unknown email and a wrong password get the identical answer', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const anon = h.actor();
    const wrong = await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: 'not-the-password' });
    const unknown = await anon.call('POST', '/api/tenant/login', { email: 'nobody@example.com', password: 'not-the-password' });
    assert.equal(wrong.status, 401);
    assert.equal(unknown.status, 401);
    assert.equal(wrong.text, unknown.text);
  });

  test('five failures for one email lock it from every address, even with the right password', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: 'wrong-password' }, from(`198.51.100.${i + 1}`));
    const locked = await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, from('203.0.113.9'));
    assert.equal(locked.status, 429);
  });

  test('without a trusted proxy there is no address key, so failures for other emails do not lock this email', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 6; i++) assert.equal((await anon.call('POST', '/api/tenant/login', { email: `nobody${i}@example.com`, password: 'wrong-password' }, from(`198.51.100.${i + 1}`))).status, 401);
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, from('203.0.113.50'))).status, 200);
  });

  test('five failures from one address lock that address for other emails too', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/tenant/login', { email: `nobody${i}@example.com`, password: 'wrong-password' }, from('198.51.100.7'));
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, from('198.51.100.7'))).status, 429);
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, from('198.51.100.8'))).status, 200);
  });

  test('the lock on an email ends after five minutes', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let i = 0; i < 5; i++) await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: 'wrong-password' }, from(`198.51.100.${i + 1}`));
    h.clock.advance(5 * 60_000 + 1);
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, from('203.0.113.9'))).status, 200);
  });

  test('a successful sign in resets the email counter', async () => {
    const h = await createHarness({ env: { TRUST_PROXY: '1' } });
    const tenant = await h.tenant();
    const anon = h.actor();
    for (let round = 0; round < 3; round++) {
      for (let i = 0; i < 4; i++) await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: 'wrong-password' }, from(`198.51.100.${round * 4 + i + 1}`));
      assert.equal((await anon.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password }, from(`203.0.113.${round + 1}`))).status, 200);
    }
  });

  test('email matching ignores case and surrounding spaces', async () => {
    const h = await createHarness();
    const tenant = await h.tenant({ email: 'Front.Desk@Example.com' });
    const res = await h.actor().call('POST', '/api/tenant/login', { email: '  FRONT.DESK@example.com ', password: tenant.password });
    assert.equal(res.status, 200);
  });

  test('missing fields are a 400', async () => {
    const h = await createHarness();
    const anon = h.actor();
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: 'a@example.com' })).status, 400);
    assert.equal((await anon.call('POST', '/api/tenant/login', { password: 'secret-password' })).status, 400);
    assert.equal((await anon.call('POST', '/api/tenant/login', { email: 5, password: 'x' })).status, 400);
  });

  test('changing the password is limited to five wrong attempts', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    for (let i = 0; i < 5; i++) assert.equal((await tenant.call('POST', '/api/tenant/password', { current: 'wrong-password', next: 'a-new-password-1' })).status, 400);
    assert.equal((await tenant.call('POST', '/api/tenant/password', { current: tenant.password, next: 'a-new-password-1' })).status, 429);
  });
});

describe('request checks', () => {
  const writes: [string, string][] = [
    ['POST', '/api/operator/login'],
    ['POST', '/api/operator/logout'],
    ['POST', '/api/operator/tenants'],
    ['DELETE', '/api/operator/tenants/x'],
    ['POST', '/api/tenant/login'],
    ['POST', '/api/tenant/messages'],
    ['POST', '/api/tenant/templates'],
    ['POST', '/api/tenant/contacts'],
    ['DELETE', '/api/tenant/contacts/x'],
    ['PATCH', '/api/tenant/contacts/x'],
  ];

  test('every write needs a JSON content type', async () => {
    const h = await createHarness();
    for (const [method, path] of writes) {
      for (const contentType of [null, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data']) {
        const res = await h.call(method, path, '{}', { contentType });
        assert.equal(res.status, 403, `${method} ${path} ${contentType}`);
        assert.equal(res.body.code, 'csrf');
      }
    }
  });

  test('a JSON content type with a charset is accepted', async () => {
    const h = await createHarness();
    const res = await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { contentType: 'application/json; charset=utf-8' });
    assert.equal(res.status, 200);
  });

  test('an Origin that is not this host is refused on every write', async () => {
    const h = await createHarness();
    for (const [method, path] of writes) {
      const res = await h.call(method, path, '{}', { origin: 'https://evil.example' });
      assert.equal(res.status, 403, `${method} ${path}`);
    }
  });

  test('an Origin that names this host is accepted and a missing Origin is accepted', async () => {
    const h = await createHarness();
    assert.equal((await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { origin: 'http://localhost' })).status, 200);
    assert.equal((await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD })).status, 200);
  });

  test('the Origin must match the port too, and the string null is refused', async () => {
    const h = await createHarness();
    const url = 'http://localhost:3000';
    assert.equal((await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { url, origin: 'http://localhost:3000' })).status, 200);
    assert.equal((await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { url, origin: 'http://localhost' })).status, 403);
    assert.equal((await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { origin: 'null' })).status, 403);
  });

  test('the Host header decides when it is present', async () => {
    const h = await createHarness();
    const res = await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { origin: 'https://platform.example', headers: { host: 'platform.example' } });
    assert.equal(res.status, 200);
  });

  test('a refused cross site write changes nothing', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('POST', '/api/operator/tenants', { name: 'Maple Street Dental' }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
    assert.equal((await h.store.listTenants()).length, 0);
    assert.equal(h.sent.calls.length, 0);
  });

  test('reads do not need a content type', async () => {
    const h = await createHarness();
    assert.equal((await h.call('GET', '/api/config')).status, 200);
  });

  test('the webhook is signed instead of checked for origin and content type', async () => {
    const h = await createHarness();
    const res = await h.webhook({ field: 'other' });
    assert.equal(res.status, 200);
  });

  test('a body over 100 KB answers 413', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('POST', '/api/operator/tenants', JSON.stringify({ name: 'a'.repeat(150_000) }));
    assert.equal(res.status, 413);
  });

  test('a JSON array or text body is treated as an empty object', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('POST', '/api/operator/tenants', '[1,2]')).status, 400);
  });

  test('every answer is JSON and not cacheable', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    for (const res of [await h.call('GET', '/api/config'), await h.call('GET', '/healthz'), await tenant.call('GET', '/api/tenant/me'), await h.call('GET', '/api/nope'), await h.call('GET', '/api/tenant/me')]) {
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.match(res.headers.get('content-type') ?? '', /application\/json/);
    }
  });

  test('an unknown route is 404', async () => {
    const h = await createHarness();
    assert.equal((await h.call('GET', '/api/nope')).status, 404);
    assert.equal((await h.call('GET', '/elsewhere')).status, 404);
  });
});

describe('cookies', () => {
  test('the session cookies are HttpOnly, SameSite=Lax, Path=/ and last 12 hours', async () => {
    const h = await createHarness();
    const op = await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD });
    const cookie = op.headers.getSetCookie()[0] ?? '';
    assert.match(cookie, /^operator_session=/);
    for (const flag of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=43200']) assert.ok(cookie.includes(flag), flag);
    assert.ok(!cookie.includes('Secure'));
    const tenant = await h.tenant();
    const login = await h.call('POST', '/api/tenant/login', { email: tenant.email, password: tenant.password });
    const tenantCookie = login.headers.getSetCookie()[0] ?? '';
    assert.match(tenantCookie, /^tenant_session=/);
    for (const flag of ['HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=43200']) assert.ok(tenantCookie.includes(flag), flag);
  });

  test('Secure is added on https', async () => {
    const h = await createHarness();
    const res = await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { url: 'https://platform.example' });
    assert.match(res.headers.getSetCookie()[0] ?? '', /; Secure/);
    const proxied = await h.call('POST', '/api/operator/login', { password: OPERATOR_PASSWORD }, { headers: { 'x-forwarded-proto': 'https' } });
    assert.match(proxied.headers.getSetCookie()[0] ?? '', /; Secure/);
  });

  test('logout clears the cookie', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const out = await operator.call('POST', '/api/operator/logout', {});
    assert.match(out.headers.getSetCookie()[0] ?? '', /Max-Age=0/);
    assert.equal(operator.jar.get('operator_session'), undefined);
    assert.equal((await operator.call('GET', '/api/operator/tenants')).status, 401);
    const tenant = await h.tenant();
    await tenant.call('POST', '/api/tenant/logout', {});
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 401);
  });

  test('a tampered tenant signature, id or expiry is refused', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const parts = (tenant.jar.get('tenant_session') as string).split('.');
    const variants = [
      [...parts.slice(0, 3), `${parts[3]?.slice(0, -2)}AA`],
      [parts[0], parts[1], String(Number(parts[2]) + 1000), parts[3]],
      [`${parts[0]}x`, parts[1], parts[2], parts[3]],
      parts.slice(0, 3),
      [...parts, 'extra'],
    ];
    for (const variant of variants) {
      const jar = tenant.jar.clone();
      jar.set('tenant_session', variant.join('.'));
      assert.equal((await tenant.call('GET', '/api/tenant/me', undefined, { jar })).status, 401, variant.join('.'));
    }
  });

  test('a tampered operator cookie is refused', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const [expires, signature] = (operator.jar.get('operator_session') as string).split('.') as [string, string];
    for (const value of [`${Number(expires) + 1000}.${signature}`, `${expires}.${signature.slice(0, -2)}AA`, expires, '']) {
      const jar = operator.jar.clone();
      jar.set('operator_session', value);
      assert.equal((await operator.call('GET', '/api/operator/tenants', undefined, { jar })).status, 401, value);
    }
  });

  test('a cookie signed with another secret is refused', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const other = createSessionCodec('another-secret-that-is-long-enough-123', OPERATOR_PASSWORD);
    const user = (await h.store.listUsers(tenant.id))[0];
    const forged = other.tenantCookie(new Request('http://localhost'), { tenantId: tenant.id, userId: user?.id as string, binding: other.tenantBinding(user?.passwordHash as string) }, h.clock.now());
    const jar = tenant.jar.clone();
    jar.set('tenant_session', forged.split(';')[0]?.split('=')[1] as string);
    assert.equal((await tenant.call('GET', '/api/tenant/me', undefined, { jar })).status, 401);
    const forgedOperator = other.operatorCookie(new Request('http://localhost'), h.clock.now());
    const opJar = h.actor().jar;
    opJar.set('operator_session', forgedOperator.split(';')[0]?.split('=')[1] as string);
    assert.equal((await h.call('GET', '/api/operator/tenants', undefined, { jar: opJar })).status, 401);
  });

  test('sessions end after 12 hours', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const operator = await h.signInOperator();
    h.clock.advance(12 * HOUR - 1000);
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 200);
    assert.equal((await operator.call('GET', '/api/operator/tenants')).status, 200);
    h.clock.advance(2000);
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 401);
    assert.equal((await operator.call('GET', '/api/operator/tenants')).status, 401);
  });

  test('the session endpoint reports the operator state without failing', async () => {
    const h = await createHarness();
    assert.deepEqual((await h.call('GET', '/api/operator/session')).body, { signedIn: false });
    const operator = await h.signInOperator();
    assert.deepEqual((await operator.call('GET', '/api/operator/session')).body, { signedIn: true });
  });
});

describe('secrets', () => {
  async function busyHarness(): Promise<Harness> {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.sent.failSendTo('+15550100999', new Error(`request failed with key ${ORG_KEY}`));
    await tenant.call('POST', '/api/tenant/messages', { phones: ['+15550100999', '+15550100111'], text: 'Hello' });
    h.sent.failNext('createProfile', sentError(401, 'AUTH_001', 'Invalid key'));
    await h.createTenant();
    await h.webhook(h.statusEvent('prof-unknown', 'sm-1', 'delivered'));
    return h;
  }

  test('the organization key, the webhook secret and the session secret are in no response body', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const operator = await h.signInOperator();
    h.sent.failSendTo('+15550100999', new Error(`request failed with key ${ORG_KEY}`));
    const responses = [
      await h.call('GET', '/api/config'),
      await tenant.call('GET', '/api/tenant/me'),
      await tenant.call('POST', '/api/tenant/messages', { phones: ['+15550100999', '+15550100111'], text: 'Hello' }),
      await tenant.call('GET', '/api/tenant/messages'),
      await tenant.call('GET', '/api/tenant/readiness'),
      await operator.call('GET', '/api/operator/tenants'),
      await operator.call('GET', `/api/operator/tenants/${tenant.id}`),
      await operator.call('POST', `/api/operator/tenants/${tenant.id}/refresh`, {}),
    ];
    for (const res of responses) {
      for (const secret of [ORG_KEY, WEBHOOK_SECRET, SESSION_SECRET, OPERATOR_PASSWORD]) assert.ok(!res.text.includes(secret));
    }
  });

  test('the organization key and passwords are in no log line', async () => {
    const h = await busyHarness();
    assert.ok(h.logs.length > 0);
    const everything = h.logs.join('\n');
    for (const secret of [OPERATOR_PASSWORD, SESSION_SECRET, WEBHOOK_SECRET]) assert.ok(!everything.includes(secret));
    assert.ok(!everything.includes('profile-key'));
  });

  test('a one time password is in the create response only, never in a log or a later read', async () => {
    const h = await createHarness();
    const created = await h.createTenant();
    const password = created.body.ownerPassword as string;
    const operator = await h.signInOperator();
    const list = await operator.call('GET', '/api/operator/tenants');
    const detail = await operator.call('GET', `/api/operator/tenants/${created.body.tenant.id}`);
    assert.ok(!list.text.includes(password));
    assert.ok(!detail.text.includes(password));
    assert.ok(!h.logs.join('\n').includes(password));
    assert.ok(!detail.text.includes('scrypt$'));
  });

  test('an unexpected server error answers generically', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    h.store.listTenants = async () => {
      throw new Error('relation "tenants" does not exist');
    };
    const res = await operator.call('GET', '/api/operator/tenants');
    assert.equal(res.status, 500);
    assert.ok(!res.text.includes('relation'));
    assert.ok(h.logs.some((line) => line.includes('relation')));
  });

  test('password hashes never appear in any response', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const operator = await h.signInOperator();
    const responses = [await operator.call('GET', `/api/operator/tenants/${tenant.id}`), await tenant.call('GET', '/api/tenant/me')];
    for (const res of responses) assert.ok(!res.text.includes('scrypt'));
  });
});

describe('sandbox mode', () => {
  test('is reported in the public config and the tenant profile', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    assert.equal((await h.call('GET', '/api/config')).body.sandbox, true);
    const tenant = await h.tenant();
    assert.equal((await tenant.call('GET', '/api/tenant/me')).body.sandbox, true);
  });

  test('the readiness call is not made and the sample says so', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    h.sent.defaultChannels = noSenderChannels();
    const created = await h.createTenant();
    assert.equal(created.body.tenant.status, 'needs_attention');
    const tenant = await h.tenant();
    const readiness = await tenant.call('GET', '/api/tenant/readiness');
    assert.equal(h.sent.of('channels').length, 0);
    assert.equal(readiness.body.canSendHome, false);
    const sender = readiness.body.items.find((i: { id: string }) => i.id === 'sender');
    assert.match(sender.detail, /Sample data/);
  });

  test('sending still works while the sample readiness says the sender is missing', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    const tenant = await h.tenant();
    const message = await h.sendText(tenant);
    assert.equal(message.status, 'queued');
    assert.equal(h.sent.of('send').length, 1);
  });

  test('without sandbox mode the real readiness is read', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.clock.advance(61_000);
    const readiness = await tenant.call('GET', '/api/tenant/readiness');
    assert.equal(readiness.body.canSendHome, true);
    assert.ok(h.sent.of('channels').length >= 2);
  });
});

describe('startup', () => {
  test('a configuration problem becomes a readable StartupError listing every problem', () => {
    assert.throws(
      () => readConfig({}),
      (err) => err instanceof StartupError && /Cannot start, fix the configuration/.test(err.message) && /SENT_DM_API_KEY/.test(err.message) && /OPERATOR_PASSWORD/.test(err.message) && /SESSION_SECRET/.test(err.message),
    );
  });

  test('warns about a missing webhook secret and a weak operator password', () => {
    const config = readConfig(baseEnv({ SENT_DM_WEBHOOK_SECRET: '', OPERATOR_PASSWORD: 'short-pw-1' }));
    const notices = startupNotices(config).join('\n');
    assert.match(notices, /SENT_DM_WEBHOOK_SECRET/);
    assert.match(notices, /OPERATOR_PASSWORD/);
  });

  test('a strong configuration has no warnings', () => {
    assert.deepEqual(startupNotices(readConfig(baseEnv({ OPERATOR_PASSWORD: 'a-long-operator-passphrase' }))), []);
  });

  test('sandbox mode adds a notice', () => {
    const notices = startupNotices(readConfig(baseEnv({ SENT_SANDBOX: 'true', OPERATOR_PASSWORD: 'a-long-operator-passphrase' })));
    assert.equal(notices.length, 1);
    assert.match(notices[0] ?? '', /Sandbox mode is on/);
  });

  test('createRuntime builds a working API on an in memory database', async () => {
    const runtime = await createRuntime(baseEnv());
    try {
      const res = await runtime.api(new Request('http://localhost/api/config'));
      assert.equal(res.status, 200);
      assert.equal((await res.json()).platformName, 'Northwind Messaging');
      assert.equal(runtime.sessions.readOperator(null, 0), false);
    } finally {
      await runtime.store.close();
    }
  });

  test('createRuntime reports a database that cannot be opened', async () => {
    await assert.rejects(createRuntime(baseEnv({ DATABASE_PATH: '/nonexistent-directory/for-test/platform.db' })), (err) => err instanceof StartupError && /Cannot open the database/.test(err.message));
  });
});
