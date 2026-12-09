import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { HttpError, MAX_BODY_BYTES, clientAddress, isSecure, json, readJson, readText, sameOrigin } from '../src/http';

const post = (headers: Record<string, string> = {}, url = 'https://platform.example/api/operator/login', method = 'POST') => new Request(url, { method, headers });

describe('sameOrigin', () => {
  test('GET and HEAD always pass', () => {
    assert.equal(sameOrigin(post({ origin: 'https://evil.example' }, undefined, 'GET')), true);
    assert.equal(sameOrigin(post({ origin: 'https://evil.example' }, undefined, 'HEAD')), true);
  });

  test('a write without an Origin header passes', () => {
    for (const method of ['POST', 'PATCH', 'DELETE']) assert.equal(sameOrigin(post({}, undefined, method)), true, method);
  });

  test('a write from the same host passes', () => {
    for (const method of ['POST', 'PATCH', 'DELETE']) assert.equal(sameOrigin(post({ origin: 'https://platform.example' }, undefined, method)), true, method);
  });

  test('a write from another host is refused', () => {
    for (const method of ['POST', 'PATCH', 'DELETE']) assert.equal(sameOrigin(post({ origin: 'https://evil.example' }, undefined, method)), false, method);
  });

  test('a look alike host is refused', () => {
    for (const origin of ['https://platform.example.evil.example', 'https://evilplatform.example', 'https://platform.example:8443', 'https://sub.platform.example']) {
      assert.equal(sameOrigin(post({ origin })), false, origin);
    }
  });

  test('the port is part of the host', () => {
    const url = 'http://localhost:3000/api/x';
    assert.equal(sameOrigin(post({ origin: 'http://localhost:3000' }, url)), true);
    assert.equal(sameOrigin(post({ origin: 'http://localhost:3001' }, url)), false);
    assert.equal(sameOrigin(post({ origin: 'http://localhost' }, url)), false);
  });

  test('the scheme is not compared, only the host', () => {
    assert.equal(sameOrigin(post({ origin: 'http://platform.example' })), true);
  });

  test('the forwarded host counts as the request host', () => {
    const url = 'http://internal:3000/api/x';
    assert.equal(sameOrigin(post({ origin: 'https://platform.example', 'x-forwarded-host': 'platform.example' }, url)), true);
    assert.equal(sameOrigin(post({ origin: 'https://platform.example', 'x-forwarded-host': 'other.example' }, url)), false);
    assert.equal(sameOrigin(post({ origin: 'https://platform.example' }, url)), false);
  });

  test('only the first forwarded host is used', () => {
    const url = 'http://internal:3000/api/x';
    assert.equal(sameOrigin(post({ origin: 'https://platform.example', 'x-forwarded-host': 'platform.example, evil.example' }, url)), true);
    assert.equal(sameOrigin(post({ origin: 'https://evil.example', 'x-forwarded-host': 'platform.example, evil.example' }, url)), false);
  });

  test('an Origin of null or garbage is refused', () => {
    assert.equal(sameOrigin(post({ origin: 'null' })), false);
    assert.equal(sameOrigin(post({ origin: 'not a url' })), false);
    assert.equal(sameOrigin(post({ origin: '' })), false);
  });
});

describe('readText', () => {
  const body = (text: string, headers: Record<string, string> = {}) => new Request('http://localhost/x', { method: 'POST', body: text, headers });

  test('returns a body at the limit', async () => {
    assert.equal((await readText(body('a'.repeat(MAX_BODY_BYTES)))).length, MAX_BODY_BYTES);
  });

  test('refuses a body one byte over with 413', async () => {
    await assert.rejects(readText(body('a'.repeat(MAX_BODY_BYTES + 1))), (err: unknown) => err instanceof HttpError && err.status === 413);
  });

  test('counts bytes, not characters', async () => {
    const text = 'é'.repeat(MAX_BODY_BYTES / 2 + 1);
    assert.ok(text.length < MAX_BODY_BYTES);
    await assert.rejects(readText(body(text)), (err: unknown) => err instanceof HttpError && err.status === 413);
    assert.equal((await readText(body('é'.repeat(MAX_BODY_BYTES / 2)))).length, MAX_BODY_BYTES / 2);
  });

  test('refuses on a declared length before reading', async () => {
    const req = new Request('http://localhost/x', { method: 'POST', body: 'tiny', headers: { 'content-length': String(MAX_BODY_BYTES + 1) } });
    await assert.rejects(readText(req), (err: unknown) => err instanceof HttpError && err.status === 413);
  });
});

describe('readText with a chunked body', () => {
  // A body with no content-length that produces 10 chunks of 50 KB on demand. `pulled` counts how many were produced.
  const chunked = () => {
    const state = { pulled: 0 };
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          if (state.pulled === 10) return controller.close();
          state.pulled++;
          controller.enqueue(new TextEncoder().encode('a'.repeat(50_000)));
        },
      },
      { highWaterMark: 0 },
    );
    const req = new Request('https://platform.example/api/operator/login', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    return { req, state };
  };

  test('stops reading past the limit and answers 413', async () => {
    const { req, state } = chunked();
    assert.equal(req.headers.get('content-length'), null);
    await assert.rejects(readText(req), (err: unknown) => err instanceof HttpError && err.status === 413);
    assert.ok(state.pulled <= 3, `pulled ${state.pulled} chunks`);
  });

  test('a chunked body under the limit is read whole', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"a":'));
        controller.enqueue(new TextEncoder().encode('1}'));
        controller.close();
      },
    });
    const req = new Request('https://platform.example/x', { method: 'POST', body: stream, duplex: 'half' } as RequestInit);
    assert.deepEqual(await readJson(req), { a: 1 });
  });
});

describe('readJson', () => {
  const req = (text: string) => new Request('http://localhost/x', { method: 'POST', body: text });

  test('parses an object', async () => {
    assert.deepEqual(await readJson(req('{"a":1}')), { a: 1 });
  });

  test('an empty body is an empty object', async () => {
    assert.deepEqual(await readJson(req('  ')), {});
  });

  test('arrays and scalars become an empty object', async () => {
    for (const text of ['[1]', '5', '"x"', 'null', 'true']) assert.deepEqual(await readJson(req(text)), {}, text);
  });

  test('invalid JSON is a 400', async () => {
    await assert.rejects(readJson(req('{oops')), (err: unknown) => err instanceof HttpError && err.status === 400);
  });

  test('an oversized body is a 413', async () => {
    await assert.rejects(readJson(req(`{"a":"${'x'.repeat(MAX_BODY_BYTES)}"}`)), (err: unknown) => err instanceof HttpError && err.status === 413);
  });
});

describe('json', () => {
  test('sets the status, type and no-store', async () => {
    const res = json({ ok: true }, 201, { 'x-extra': '1' });
    assert.equal(res.status, 201);
    assert.equal(res.headers.get('content-type'), 'application/json');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-extra'), '1');
    assert.deepEqual(await res.json(), { ok: true });
  });
});

describe('clientAddress', () => {
  const withHeaders = (headers: Record<string, string>) => new Request('http://localhost/x', { headers });

  test('is unknown without proxy headers', () => {
    assert.equal(clientAddress(withHeaders({}), false), 'unknown');
    assert.equal(clientAddress(withHeaders({}), 1), 'unknown');
  });

  test('ignores forwarding headers unless a proxy is trusted', () => {
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4' }), false), 'unknown');
    assert.equal(clientAddress(withHeaders({ 'x-real-ip': '203.0.113.7' }), false), 'unknown');
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9' }), ''), 'unknown');
  });

  test('rotating the forwarded address does not change the key without a trusted proxy', () => {
    const keys = new Set(['203.0.113.1', '203.0.113.2', '203.0.113.3'].map((ip) => clientAddress(withHeaders({ 'x-forwarded-for': ip }), false)));
    assert.equal(keys.size, 1);
  });

  test('one trusted hop reads the last forwarded entry', () => {
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4' }), 1), '198.51.100.4');
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9' }), 1), '203.0.113.9');
  });

  test('counts the configured number of trusted hops from the right', () => {
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4, 192.0.2.1' }), 2), '198.51.100.4');
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4, 192.0.2.1' }), 3), '203.0.113.9');
  });

  test('fewer entries than trusted hops is unknown, never the client controlled first entry', () => {
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9' }), 5), 'unknown');
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4' }), 3), 'unknown');
  });

  test('an empty entry at the chosen position is unknown', () => {
    assert.equal(clientAddress(withHeaders({ 'x-forwarded-for': '203.0.113.9,' }), 1), 'unknown');
  });

  test('only a positive whole number of hops is accepted', () => {
    const request = withHeaders({ 'x-forwarded-for': '203.0.113.9, 198.51.100.4' });
    for (const value of [true, 0, -1, 1.5, Number.NaN, 'loopback', '1', '']) assert.equal(clientAddress(request, value), 'unknown', String(value));
  });

  test('x-real-ip is never read', () => {
    assert.equal(clientAddress(withHeaders({ 'x-real-ip': '203.0.113.7' }), 1), 'unknown');
    assert.equal(clientAddress(withHeaders({ 'x-real-ip': '203.0.113.7', 'x-forwarded-for': '198.51.100.4' }), 1), '198.51.100.4');
  });
});

describe('isSecure', () => {
  test('follows the scheme and the forwarded protocol', () => {
    assert.equal(isSecure(new Request('https://platform.example/x')), true);
    assert.equal(isSecure(new Request('http://localhost/x')), false);
    assert.equal(isSecure(new Request('http://internal/x', { headers: { 'x-forwarded-proto': 'https, http' } })), true);
    assert.equal(isSecure(new Request('http://internal/x', { headers: { 'x-forwarded-proto': 'http' } })), false);
  });
});
