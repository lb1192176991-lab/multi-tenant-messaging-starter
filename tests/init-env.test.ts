import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { formatEnvValue } from '../scripts/env-file';
import { buildEnvText, InitError, nextSteps, run } from '../scripts/init-env';
import { loadConfig } from '../src/config';

const TEMPLATE = readFileSync(new URL('../.env.example', import.meta.url), 'utf8');
const random = (bytes: number) => `Rand${'0123456789'.repeat(10)}`.slice(0, bytes + 4);
const line = (text: string, key: string) => new RegExp(`^${key}=(.*)$`, 'm').exec(text)?.[1];

describe('buildEnvText', () => {
  test('generates the secrets, leaves the key and webhook secret empty and turns sandbox on', () => {
    const result = buildEnvText(TEMPLATE, { live: false, random });
    assert.equal(line(result.text, 'SENT_DM_API_KEY'), '');
    assert.equal(line(result.text, 'SENT_SANDBOX'), 'true');
    assert.equal(line(result.text, 'SENT_DM_WEBHOOK_SECRET'), '');
    assert.equal(line(result.text, 'SESSION_SECRET')?.length, 52);
    assert.ok((line(result.text, 'OPERATOR_PASSWORD')?.length ?? 0) >= 12);
    assert.doesNotMatch(result.text, /change-me/);
    assert.deepEqual(result.generated, ['OPERATOR_PASSWORD', 'SESSION_SECRET']);
    assert.deepEqual(result.empty, ['SENT_DM_API_KEY', 'PUBLIC_BASE_URL', 'SENT_DM_WEBHOOK_SECRET']);
  });

  test('keeps the comments and the other settings of the example', () => {
    const { text } = buildEnvText(TEMPLATE, { live: false, random });
    assert.match(text, /# Organization API key from the Sent dashboard/);
    assert.equal(line(text, 'PLATFORM_NAME'), 'Northwind Messaging');
    assert.equal(line(text, 'DATABASE_PATH'), './data/platform.db');
    assert.match(text, /^# SENT_BASE_URL=http:\/\/127\.0\.0\.1:4010$/m);
  });

  test('writes the given values and --live turns sandbox off', () => {
    const result = buildEnvText(TEMPLATE, {
      apiKey: 'sk_test_value',
      operatorPassword: 'a long passphrase here',
      publicUrl: 'https://app.example.com/',
      databaseUrl: 'postgres://user:pw@db.example.com/app?sslmode=require',
      live: true,
      random,
    });
    assert.equal(line(result.text, 'SENT_DM_API_KEY'), 'sk_test_value');
    assert.equal(line(result.text, 'SENT_SANDBOX'), 'false');
    assert.equal(line(result.text, 'OPERATOR_PASSWORD'), "'a long passphrase here'");
    assert.equal(line(result.text, 'PUBLIC_BASE_URL'), 'https://app.example.com');
    assert.equal(line(result.text, 'DATABASE_URL'), 'postgres://user:pw@db.example.com/app?sslmode=require');
    assert.deepEqual(result.generated, ['SESSION_SECRET']);
    assert.ok(!result.empty.includes('SENT_DM_API_KEY'));
  });

  test('the result passes the configuration check of the app', () => {
    const { text } = buildEnvText(TEMPLATE, { apiKey: 'sk_test_value', live: false });
    const env = Object.fromEntries(text.split('\n').filter((l) => /^[A-Z]/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    const config = loadConfig(env);
    assert.equal(config.sandbox, true);
    assert.ok(config.sessionSecret.length >= 32);
  });

  test('two runs generate different secrets', () => {
    const one = buildEnvText(TEMPLATE, { live: false });
    const two = buildEnvText(TEMPLATE, { live: false });
    assert.notEqual(line(one.text, 'SESSION_SECRET'), line(two.text, 'SESSION_SECRET'));
    assert.notEqual(line(one.text, 'OPERATOR_PASSWORD'), line(two.text, 'OPERATOR_PASSWORD'));
  });

  test('rejects bad input with a clear error', () => {
    assert.throws(() => buildEnvText(TEMPLATE, { live: false, operatorPassword: 'short' }), InitError);
    assert.throws(() => buildEnvText(TEMPLATE, { live: false, publicUrl: 'http://app.example.com' }), /https/);
    assert.throws(() => buildEnvText(TEMPLATE, { live: false, publicUrl: 'not a url' }), /not a valid address/);
    assert.throws(() => buildEnvText(TEMPLATE, { live: false, databaseUrl: 'mysql://x' }), /Postgres/);
    assert.throws(() => buildEnvText(TEMPLATE, { live: false, apiKey: 'a\nEVIL=1' }), /line break/);
  });

  test('formatEnvValue quotes only what needs it', () => {
    assert.equal(formatEnvValue('plain-Value_1/+='), 'plain-Value_1/+=');
    assert.equal(formatEnvValue('has#hash'), "'has#hash'");
    assert.equal(formatEnvValue('cost$5'), "'cost$5'");
    assert.throws(() => formatEnvValue("it's"), /single quote/);
  });

  test('next steps mention the missing key and sandbox', () => {
    assert.match(nextSteps({ empty: ['SENT_DM_API_KEY'] }, false).join('\n'), /SENT_DM_API_KEY/);
    assert.match(nextSteps({ empty: [] }, false).join('\n'), /Sandbox mode is on/);
    assert.doesNotMatch(nextSteps({ empty: [] }, true).join('\n'), /Sandbox/);
  });
});

describe('run', () => {
  function project() {
    const root = mkdtempSync(join(tmpdir(), 'init-'));
    writeFileSync(join(root, '.env.example'), TEMPLATE);
    return root;
  }
  const capture = () => {
    const out: string[] = [];
    const err: string[] = [];
    return { out, err, deps: { log: (l: string) => void out.push(l), error: (l: string) => void err.push(l) } };
  };

  test('writes .env with mode 600 and prints no secret', () => {
    const root = project();
    const c = capture();
    const code = run(['--api-key', 'sk_test_supersecret'], {}, { root, ...c.deps });
    assert.equal(code, 0);
    const file = join(root, '.env');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const text = readFileSync(file, 'utf8');
    assert.equal(line(text, 'SENT_DM_API_KEY'), 'sk_test_supersecret');
    const printed = c.out.join('\n');
    assert.ok(!printed.includes('sk_test_supersecret'));
    assert.ok(!printed.includes(line(text, 'SESSION_SECRET') as string));
    assert.ok(!printed.includes(line(text, 'OPERATOR_PASSWORD') as string));
    assert.match(printed, /Generated:\s+OPERATOR_PASSWORD, SESSION_SECRET/);
    assert.match(printed, /Still empty:\s+PUBLIC_BASE_URL, SENT_DM_WEBHOOK_SECRET/);
  });

  test('reads the key from SENT_DM_API_KEY of the environment', () => {
    const root = project();
    assert.equal(run([], { SENT_DM_API_KEY: 'sk_from_env' }, { root, ...capture().deps }), 0);
    assert.equal(line(readFileSync(join(root, '.env'), 'utf8'), 'SENT_DM_API_KEY'), 'sk_from_env');
  });

  test('refuses to overwrite an existing .env unless --force', () => {
    const root = project();
    writeFileSync(join(root, '.env'), 'KEEP=1\n');
    const c = capture();
    assert.equal(run([], {}, { root, ...c.deps }), 1);
    assert.equal(readFileSync(join(root, '.env'), 'utf8'), 'KEEP=1\n');
    assert.match(c.err.join('\n'), /--force/);
    assert.equal(run(['--force'], {}, { root, ...capture().deps }), 0);
    assert.notEqual(readFileSync(join(root, '.env'), 'utf8'), 'KEEP=1\n');
  });

  test('reports a bad flag and a bad value with exit code 1', () => {
    const root = project();
    const c = capture();
    assert.equal(run(['--nope'], {}, { root, ...c.deps }), 1);
    assert.equal(run(['--public-url', 'http://app.example.com'], {}, { root, ...c.deps }), 1);
    assert.equal(statSync(root).isDirectory(), true);
    assert.throws(() => readFileSync(join(root, '.env')));
  });

  test('--help prints the usage', () => {
    const c = capture();
    assert.equal(run(['--help'], {}, { root: mkdtempSync(join(tmpdir(), 'init-')), ...c.deps }), 0);
    assert.match(c.out.join('\n'), /npm run init/);
  });

  test('fails clearly when .env.example is missing', () => {
    const root = mkdtempSync(join(tmpdir(), 'init-'));
    mkdirSync(root, { recursive: true });
    const c = capture();
    assert.equal(run([], {}, { root, ...c.deps }), 1);
    assert.match(c.err.join('\n'), /\.env\.example/);
  });
});
