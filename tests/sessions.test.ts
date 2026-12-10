import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { OPERATOR_COOKIE, SESSION_MS, TENANT_COOKIE, createSessionCodec } from '../src/sessions';

const SECRET = 's'.repeat(32);
const NOW = Date.UTC(2026, 0, 5, 12, 0, 0);
const OPERATOR_PASSWORD = 'operator-password-1';
const codec = createSessionCodec(SECRET, OPERATOR_PASSWORD);
const http = new Request('http://localhost/api/x');
const https = new Request('https://platform.example/api/x');
const claims = { tenantId: 'tenant-1', userId: 'user-1', binding: codec.tenantBinding('scrypt$16384$8$1$salt$hash') };

// Turns a Set-Cookie value into the Cookie header a browser would send back.
const header = (setCookie: string) => setCookie.split(';')[0] as string;
const cookieValue = (setCookie: string) => header(setCookie).split('=').slice(1).join('=');
const swap = (setCookie: string, name: string) => `${name}=${cookieValue(setCookie)}`;

describe('operator cookie', () => {
  test('round trips', () => {
    assert.equal(codec.readOperator(header(codec.operatorCookie(http, NOW)), NOW + 1000), true);
  });

  test('flags on http', () => {
    assert.equal(codec.operatorCookie(http, NOW).split('; ').slice(1).join('; '), `HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MS / 1000}`);
  });

  test('adds Secure on https and behind an https proxy', () => {
    assert.match(codec.operatorCookie(https, NOW), /; Secure$/);
    const proxied = new Request('http://internal/api', { headers: { 'x-forwarded-proto': 'https' } });
    assert.match(codec.operatorCookie(proxied, NOW), /; Secure$/);
    assert.doesNotMatch(codec.operatorCookie(http, NOW), /Secure/);
  });

  test('lasts 12 hours and no longer', () => {
    const cookie = header(codec.operatorCookie(http, NOW));
    assert.equal(codec.readOperator(cookie, NOW + SESSION_MS - 1), true);
    assert.equal(codec.readOperator(cookie, NOW + SESSION_MS), false);
    assert.equal(codec.readOperator(cookie, NOW + SESSION_MS + 1), false);
  });

  test('a tampered expiry or signature is rejected', () => {
    const value = cookieValue(codec.operatorCookie(http, NOW));
    const [expires, signature] = value.split('.') as [string, string];
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${Number(expires) + 1_000_000}.${signature}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.${signature.slice(0, -2)}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=${expires}.${signature}.extra`, NOW), false);
  });

  test('a cookie issued for another operator password is rejected', () => {
    const rotated = createSessionCodec(SECRET, 'a-different-operator-password');
    assert.equal(rotated.readOperator(header(codec.operatorCookie(http, NOW)), NOW), false);
    assert.equal(rotated.readOperator(header(rotated.operatorCookie(http, NOW)), NOW), true);
  });

  test('a cookie signed with another secret is rejected', () => {
    const other = createSessionCodec('o'.repeat(32), OPERATOR_PASSWORD);
    assert.equal(codec.readOperator(header(other.operatorCookie(http, NOW)), NOW), false);
  });

  test('missing, empty and garbage headers read as signed out', () => {
    for (const value of [undefined, null, '', 'a=b', `${OPERATOR_COOKIE}=`, `${OPERATOR_COOKIE}=garbage`, `${OPERATOR_COOKIE}=..`, `${OPERATOR_COOKIE}=abc.def`]) {
      assert.equal(codec.readOperator(value, NOW), false, String(value));
    }
  });

  test('is found among other cookies', () => {
    const cookie = header(codec.operatorCookie(http, NOW));
    assert.equal(codec.readOperator(`theme=dark; ${cookie}; other=1`, NOW), true);
    assert.equal(codec.readOperator(`x_${cookie}`, NOW), false);
  });

  test('a tenant cookie cannot be replayed as an operator cookie', () => {
    const tenant = codec.tenantCookie(http, claims, NOW);
    assert.equal(codec.readOperator(swap(tenant, OPERATOR_COOKIE), NOW), false);
  });

  test('a non numeric or far future expiry is rejected', () => {
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=NaN.x`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=-5.x`, NOW), false);
    assert.equal(codec.readOperator(`${OPERATOR_COOKIE}=1e99.x`, NOW), false);
  });

  test('the clear variant expires at once', () => {
    assert.equal(codec.clearOperatorCookie(http), `${OPERATOR_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    assert.match(codec.clearOperatorCookie(https), /Max-Age=0; Secure$/);
    assert.equal(codec.readOperator(header(codec.clearOperatorCookie(http)), NOW), false);
  });
});

describe('tenant cookie', () => {
  test('round trips and carries the ids', () => {
    assert.deepEqual(codec.readTenant(header(codec.tenantCookie(http, claims, NOW)), NOW + 5), claims);
  });

  test('the value is tenant, user, expiry, password binding and signature', () => {
    const parts = cookieValue(codec.tenantCookie(http, claims, NOW)).split('.');
    assert.equal(parts.length, 5);
    assert.deepEqual(parts.slice(0, 4), ['tenant-1', 'user-1', String(NOW + SESSION_MS), claims.binding]);
  });

  test('flags match the operator cookie', () => {
    assert.match(codec.tenantCookie(http, claims, NOW), new RegExp(`^${TENANT_COOKIE}=[^;]+; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200$`));
    assert.match(codec.tenantCookie(https, claims, NOW), /; Secure$/);
  });

  test('expires after 12 hours', () => {
    const cookie = header(codec.tenantCookie(http, claims, NOW));
    assert.ok(codec.readTenant(cookie, NOW + SESSION_MS - 1));
    assert.equal(codec.readTenant(cookie, NOW + SESSION_MS), null);
  });

  test('changing the tenant or user id is rejected', () => {
    const [tenantId, userId, expires, binding, signature] = cookieValue(codec.tenantCookie(http, claims, NOW)).split('.') as [string, string, string, string, string];
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=other-tenant.${userId}.${expires}.${binding}.${signature}`, NOW), null);
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=${tenantId}.other-user.${expires}.${binding}.${signature}`, NOW), null);
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=${tenantId}.${userId}.${Number(expires) + 1}.${binding}.${signature}`, NOW), null);
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=${tenantId}.${userId}.${expires}.${codec.tenantBinding('another-hash')}.${signature}`, NOW), null);
  });

  test('a tampered or truncated signature is rejected', () => {
    const value = cookieValue(codec.tenantCookie(http, claims, NOW));
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=${value.slice(0, -1)}${value.endsWith('A') ? 'B' : 'A'}`, NOW), null);
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=${value.slice(0, -3)}`, NOW), null);
  });

  test('a cookie signed with another secret is rejected', () => {
    const other = createSessionCodec('o'.repeat(32), OPERATOR_PASSWORD);
    assert.equal(codec.readTenant(header(other.tenantCookie(http, claims, NOW)), NOW), null);
  });

  test('an operator cookie cannot be replayed as a tenant cookie', () => {
    const operator = codec.operatorCookie(http, NOW);
    assert.equal(codec.readTenant(swap(operator, TENANT_COOKIE), NOW), null);
    const [expires, signature] = cookieValue(operator).split('.') as [string, string];
    assert.equal(codec.readTenant(`${TENANT_COOKIE}=a.b.${expires}.x.${signature}`, NOW), null);
  });

  test('malformed values read as signed out', () => {
    for (const value of [undefined, null, '', `${TENANT_COOKIE}=`, `${TENANT_COOKIE}=a.b.c`, `${TENANT_COOKIE}=a.b.c.d`, `${TENANT_COOKIE}=a.b.c.d.e.f`, `${TENANT_COOKIE}=..${NOW + 1}.b.x`, `${TENANT_COOKIE}=a..${NOW + 1}.b.x`, `${TENANT_COOKIE}=a.b.${NOW + 1}..x`]) {
      assert.equal(codec.readTenant(value, NOW), null, String(value));
    }
  });

  test('ids that contain a dot cannot be encoded', () => {
    assert.throws(() => codec.tenantCookie(http, { tenantId: 'a.b', userId: 'u', binding: 'b' }, NOW));
    assert.throws(() => codec.tenantCookie(http, { tenantId: 't', userId: 'u.v', binding: 'b' }, NOW));
  });

  test('the binding follows the stored password hash', () => {
    assert.equal(codec.tenantBinding('hash-a'), codec.tenantBinding('hash-a'));
    assert.notEqual(codec.tenantBinding('hash-a'), codec.tenantBinding('hash-b'));
    assert.notEqual(codec.tenantBinding('hash-a'), createSessionCodec('o'.repeat(32), OPERATOR_PASSWORD).tenantBinding('hash-a'));
    assert.equal(codec.tenantBindingMatches(claims, 'scrypt$16384$8$1$salt$hash'), true);
    assert.equal(codec.tenantBindingMatches(claims, 'scrypt$16384$8$1$salt$other'), false);
  });

  test('the clear variant expires at once', () => {
    assert.equal(codec.clearTenantCookie(http), `${TENANT_COOKIE}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`);
    assert.match(codec.clearTenantCookie(https), /Secure$/);
  });
});
