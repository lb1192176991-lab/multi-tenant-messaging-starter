import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { type WebhookClient, parseArgs, registerWebhook, run, webhookEndpoint } from '../scripts/setup';

const API_KEY = 'sent_test_fake_key_0000';
const URL_BASE = 'https://platform.example.com';

interface Fake {
  client: WebhookClient;
  created: Record<string, unknown>[];
  deleted: string[];
}

function fakeClient(existing: { id: string; endpoint_url: string }[] = [], options: { secret?: string | null; failCreate?: Error } = {}): Fake {
  const created: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  const client: WebhookClient = {
    webhooks: {
      async *list() {
        for (const webhook of existing) yield webhook;
      },
      async create(params) {
        if (options.failCreate) throw options.failCreate;
        created.push({ ...params });
        return { data: { id: 'wh_new', endpoint_url: params.endpoint_url, signing_secret: options.secret === undefined ? 'whsec_fake_secret' : options.secret } };
      },
      async delete(id) {
        deleted.push(id);
      },
    },
  };
  return { client, created, deleted };
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return { out, err, deps: { log: (line: string) => out.push(line), error: (line: string) => err.push(line) } };
}

describe('webhookEndpoint', () => {
  test('appends the webhook path to an https address', () => {
    assert.equal(webhookEndpoint(URL_BASE), `${URL_BASE}/webhooks/sent`);
  });

  test('ignores a trailing slash and a path that is already there', () => {
    assert.equal(webhookEndpoint(`${URL_BASE}/`), `${URL_BASE}/webhooks/sent`);
    assert.equal(webhookEndpoint(`${URL_BASE}/webhooks/sent`), `${URL_BASE}/webhooks/sent`);
  });

  test('keeps a base path', () => {
    assert.equal(webhookEndpoint(`${URL_BASE}/app/`), `${URL_BASE}/app/webhooks/sent`);
  });

  test('accepts http only for localhost', () => {
    assert.equal(webhookEndpoint('http://localhost:3000'), 'http://localhost:3000/webhooks/sent');
    assert.equal(webhookEndpoint('http://127.0.0.1:3000'), 'http://127.0.0.1:3000/webhooks/sent');
    assert.throws(() => webhookEndpoint('http://platform.example.com'), /https/);
  });

  test('rejects other schemes, credentials, queries and text that is not a URL', () => {
    assert.throws(() => webhookEndpoint('ftp://platform.example.com'), /https/);
    assert.throws(() => webhookEndpoint('https://user:pass@platform.example.com'), /credentials/);
    assert.throws(() => webhookEndpoint(`${URL_BASE}?a=1`), /query/);
    assert.throws(() => webhookEndpoint('platform.example.com'), /not a valid URL/);
  });
});

describe('parseArgs', () => {
  test('reads the command, the address and the flags in any order', () => {
    assert.deepEqual(parseArgs(['webhook', '--force', URL_BASE, '--write-env']), { command: 'webhook', url: URL_BASE, force: true, writeEnv: true });
    assert.deepEqual(parseArgs(['webhook', URL_BASE]), { command: 'webhook', url: URL_BASE, force: false, writeEnv: false });
  });
});

describe('registerWebhook', () => {
  test('subscribes to message events and lets profile events reach the organization webhook', async () => {
    const fake = fakeClient();
    const result = await registerWebhook(fake.client, URL_BASE);
    assert.equal(result.signingSecret, 'whsec_fake_secret');
    assert.equal(result.replaced, 0);
    assert.deepEqual(fake.created, [
      { display_name: 'Multi-tenant messaging starter', endpoint_url: `${URL_BASE}/webhooks/sent`, event_types: ['message'], is_inheritable: true },
    ]);
  });

  test('refuses to duplicate an existing webhook for the same address', async () => {
    const fake = fakeClient([{ id: 'wh_old', endpoint_url: `${URL_BASE}/webhooks/sent` }]);
    await assert.rejects(registerWebhook(fake.client, URL_BASE), /already exists.*--force/s);
    assert.deepEqual(fake.created, []);
    assert.deepEqual(fake.deleted, []);
  });

  test('force replaces only the webhooks for the same address', async () => {
    const fake = fakeClient([
      { id: 'wh_old', endpoint_url: `${URL_BASE}/webhooks/sent` },
      { id: 'wh_other', endpoint_url: 'https://other.example.com/webhooks/sent' },
    ]);
    const result = await registerWebhook(fake.client, URL_BASE, { force: true });
    assert.deepEqual(fake.deleted, ['wh_old']);
    assert.equal(result.replaced, 1);
    assert.equal(fake.created.length, 1);
  });

  test('fails when Sent returns no signing secret', async () => {
    const fake = fakeClient([], { secret: null });
    await assert.rejects(registerWebhook(fake.client, URL_BASE), /signing secret/);
  });

  test('an invalid address never reaches Sent', async () => {
    const fake = fakeClient();
    await assert.rejects(registerWebhook(fake.client, 'http://platform.example.com'));
    assert.deepEqual(fake.created, []);
  });
});

describe('run', () => {
  test('prints the signing secret once with instructions and never the API key', async () => {
    const { out, err, deps } = capture();
    const code = await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, { ...deps, createClient: () => fakeClient().client });
    assert.equal(code, 0);
    const text = out.join('\n');
    assert.equal(text.split('whsec_fake_secret').length - 1, 1);
    assert.match(text, /SENT_DM_WEBHOOK_SECRET/);
    assert.ok(!text.includes(API_KEY));
    assert.deepEqual(err, []);
  });

  test('passes the API key to the client factory', async () => {
    const { deps } = capture();
    let received = '';
    await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, {
      ...deps,
      createClient: (key) => {
        received = key;
        return fakeClient().client;
      },
    });
    assert.equal(received, API_KEY);
  });

  test('exits with an error and no output of the secret when the API key is missing', async () => {
    const { out, err, deps } = capture();
    const code = await run(['webhook', URL_BASE], {}, { ...deps, createClient: () => fakeClient().client });
    assert.equal(code, 1);
    assert.match(err.join('\n'), /SENT_DM_API_KEY is not set/);
    assert.deepEqual(out, []);
  });

  test('prints the usage for an unknown command or a missing address', async () => {
    const { err, deps } = capture();
    assert.equal(await run([], { SENT_DM_API_KEY: API_KEY }, deps), 1);
    assert.equal(await run(['webhook'], { SENT_DM_API_KEY: API_KEY }, deps), 1);
    assert.equal(await run(['templates'], { SENT_DM_API_KEY: API_KEY }, deps), 1);
    assert.equal(err.length, 3);
    assert.match(err[0] ?? '', /Usage/);
  });

  test('redacts the API key from an error message', async () => {
    const { err, deps } = capture();
    const code = await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, {
      ...deps,
      createClient: () => fakeClient([], { failCreate: new Error(`401 invalid key ${API_KEY}`) }).client,
    });
    assert.equal(code, 1);
    assert.ok(!err.join('\n').includes(API_KEY));
    assert.match(err.join('\n'), /\[redacted\]/);
  });

  test('write-env saves the secret to the given file only when asked', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'setup-'));
    const file = join(dir, '.env');
    const { deps } = capture();
    await run(['webhook', URL_BASE, '--write-env'], { SENT_DM_API_KEY: API_KEY }, { ...deps, envFile: file, createClient: () => fakeClient().client });
    assert.equal(readFileSync(file, 'utf8'), 'SENT_DM_WEBHOOK_SECRET=whsec_fake_secret\n');
  });

  test('an existing webhook gives a non zero exit unless force is set', async () => {
    const existing = [{ id: 'wh_old', endpoint_url: `${URL_BASE}/webhooks/sent` }];
    const first = capture();
    assert.equal(await run(['webhook', URL_BASE], { SENT_DM_API_KEY: API_KEY }, { ...first.deps, createClient: () => fakeClient(existing).client }), 1);
    const second = capture();
    assert.equal(await run(['webhook', URL_BASE, '--force'], { SENT_DM_API_KEY: API_KEY }, { ...second.deps, createClient: () => fakeClient(existing).client }), 0);
    assert.match(second.out.join('\n'), /Replaced 1 existing webhook/);
  });
});
