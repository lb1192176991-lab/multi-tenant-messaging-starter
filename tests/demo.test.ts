import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import { DEMO_PASSWORD, DEMO_TENANTS } from '../scripts/demo-data';
import {
  bannerText,
  buildAppEnv,
  buildMockEnv,
  DemoError,
  type DemoDeps,
  type DemoEnvInput,
  generateSecrets,
  type Proc,
  type ProcSpec,
  parseDemoArgs,
  pickFreePort,
  runDemo,
  waitUntilHealthy,
} from '../scripts/demo';
import { loadConfig } from '../src/config';

const input = (over: Partial<DemoEnvInput> = {}): DemoEnvInput => ({
  appPort: 3001,
  mockPort: 4011,
  databasePath: '/tmp/sent-demo-x/demo.db',
  sessionSecret: 'a'.repeat(48),
  webhookSecret: 'whsec_test',
  operatorPassword: 'operator-demo-passphrase',
  base: {},
  ...over,
});

describe('pickFreePort', () => {
  test('returns the start port when it is free', async () => {
    assert.equal(await pickFreePort(3000, async () => true), 3000);
  });

  test('falls forward to the next free port and skips taken ones', async () => {
    const busy = new Set([3000, 3001]);
    assert.equal(await pickFreePort(3000, async (port) => !busy.has(port)), 3002);
    assert.equal(await pickFreePort(3000, async () => true, [3000]), 3001);
  });

  test('gives up with a clear error when nothing is free', async () => {
    await assert.rejects(pickFreePort(3000, async () => false), (err: unknown) => err instanceof DemoError && /No free port/.test(err.message));
  });
});

describe('the child environments', () => {
  const dirty = { PATH: '/usr/bin', HOME: '/home/x', SENT_DM_API_KEY: 'sk_live_real', OPERATOR_PASSWORD: 'real-pass', DATABASE_URL: 'postgres://real', VERCEL: '1', SENT_BASE_URL: 'https://api.sent.dm' };

  test('the app env points at the mock and ignores the calling environment', () => {
    const env = buildAppEnv(input({ base: dirty }));
    assert.equal(env.SENT_BASE_URL, 'http://127.0.0.1:4011');
    assert.equal(env.SENT_SANDBOX, 'false');
    assert.notEqual(env.SENT_DM_API_KEY, 'sk_live_real');
    assert.equal(env.OPERATOR_PASSWORD, 'operator-demo-passphrase');
    assert.equal(env.DATABASE_URL, '');
    assert.equal(env.VERCEL, undefined);
    assert.equal(env.PATH, '/usr/bin');
    assert.ok(!JSON.stringify(env).includes('sk_live_real'));
  });

  test('every setting of .env.example is set, so a local .env cannot fill a gap', () => {
    const keys = readFileSync(new URL('../.env.example', import.meta.url), 'utf8')
      .split('\n')
      .map((line) => /^#?\s*([A-Z][A-Z0-9_]*)=/.exec(line)?.[1])
      .filter((key): key is string => Boolean(key));
    const env = buildAppEnv(input());
    for (const key of keys) assert.ok(key in env, `${key} is missing`);
  });

  test('the app env is a valid configuration', () => {
    const config = loadConfig(buildAppEnv(input({ sessionSecret: generateSecrets().sessionSecret })));
    assert.equal(config.port, 3001);
    assert.equal(config.sandbox, false);
    assert.equal(config.databasePath, '/tmp/sent-demo-x/demo.db');
    assert.equal(config.publicBaseUrl, 'http://127.0.0.1:3001');
  });

  test('the mock env posts webhooks to the app with the shared secret', () => {
    const env = buildMockEnv(input({ base: dirty }));
    assert.equal(env.MOCK_SENT_PORT, '4011');
    assert.equal(env.MOCK_WEBHOOK_URL, 'http://127.0.0.1:3001/webhooks/sent');
    assert.equal(env.SENT_DM_WEBHOOK_SECRET, 'whsec_test');
    assert.equal(env.SENT_DM_API_KEY, undefined);
  });

  test('generated secrets are long and differ between runs', () => {
    const one = generateSecrets();
    const two = generateSecrets();
    assert.ok(one.sessionSecret.length >= 32);
    assert.notEqual(one.sessionSecret, two.sessionSecret);
    assert.notEqual(one.webhookSecret, two.webhookSecret);
  });
});

describe('parseDemoArgs and the banner', () => {
  test('reads the flags and reports unknown ones', () => {
    assert.deepEqual(parseDemoArgs(['--production', '--verbose']), { production: true, verbose: true, help: false, unknown: [] });
    assert.deepEqual(parseDemoArgs(['--nope']).unknown, ['--nope']);
  });

  test('the banner lists the urls, the logins and says they are sample values', () => {
    const text = bannerText({ appPort: 3001, mockPort: 4011, operatorPassword: 'operator-demo-passphrase', production: false });
    assert.match(text, /http:\/\/127\.0\.0\.1:3001\/operator/);
    assert.match(text, /http:\/\/127\.0\.0\.1:3001\/tenant\/login/);
    assert.ok(text.includes('operator-demo-passphrase'));
    assert.ok(text.includes(DEMO_PASSWORD));
    for (const tenant of DEMO_TENANTS) assert.ok(text.includes(tenant.ownerEmail));
    assert.match(text, /sample values/);
    assert.match(text, /Ctrl\+C/);
  });
});

describe('waitUntilHealthy', () => {
  const never = new Promise<never>(() => {});
  test('answers healthy after a few failures', async () => {
    let calls = 0;
    const fetchFake = (async () => {
      calls++;
      if (calls < 3) throw new Error('refused');
      return { ok: true } as Response;
    }) as unknown as typeof fetch;
    const result = await waitUntilHealthy('http://x/healthz', { fetch: fetchFake, sleep: async () => {}, now: () => 0 }, never);
    assert.equal(result, 'healthy');
    assert.equal(calls, 3);
  });

  test('stops when the child failed', async () => {
    const fetchFake = (async () => {
      throw new Error('refused');
    }) as unknown as typeof fetch;
    const result = await waitUntilHealthy('http://x/healthz', { fetch: fetchFake, sleep: async () => await Promise.resolve(), now: () => 0 }, Promise.resolve());
    assert.equal(result, 'failed');
  });

  test('times out', async () => {
    let clock = 0;
    const fetchFake = (async () => ({ ok: false }) as Response) as unknown as typeof fetch;
    const result = await waitUntilHealthy('http://x/healthz', { fetch: fetchFake, sleep: async () => {
        clock += 1000;
      }, now: () => clock }, never, {}, 3000);
    assert.equal(result, 'timeout');
  });
});

interface Harness {
  deps: DemoDeps;
  started: ProcSpec[];
  stopped: string[];
  removed: string[];
  seeded: Record<string, string>[];
  logs: string[];
  errors: string[];
  signal: () => void;
  exit: (label: string, code: number) => void;
}

function harness(over: { healthy?: boolean; freePorts?: (port: number) => boolean; production?: boolean; build?: boolean; stopOnBanner?: boolean } = {}): Harness {
  const started: ProcSpec[] = [];
  const stopped: string[] = [];
  const removed: string[] = [];
  const seeded: Record<string, string>[] = [];
  const logs: string[] = [];
  const errors: string[] = [];
  const exits = new Map<string, (code: number | null) => void>();
  let handler: () => void = () => {};
  const harnessRef: { signal: () => void } = { signal: () => handler() };

  const deps: DemoDeps = {
    rootDir: '/repo',
    baseEnv: { PATH: '/usr/bin', SENT_DM_API_KEY: 'sk_live_real' },
    startProc(spec): Proc {
      started.push(spec);
      let resolve: (code: number | null) => void = () => {};
      const exited = new Promise<number | null>((r) => {
        resolve = r;
      });
      exits.set(spec.label, resolve);
      return {
        exited,
        async stop() {
          stopped.push(spec.label);
          resolve(0);
        },
      };
    },
    makeTempDir: async () => '/tmp/sent-demo-fake',
    removeDir: async (dir) => void removed.push(dir),
    isPortFree: async (port) => (over.freePorts ? over.freePorts(port) : true),
    seed: async (env) => void seeded.push(env),
    hasProductionBuild: () => over.build ?? false,
    fetch: (async () => ({ ok: over.healthy ?? true }) as Response) as unknown as typeof fetch,
    sleep: async () => await Promise.resolve(),
    now: (() => {
      let t = 0;
      return () => (t += 60_000);
    })(),
    random: (bytes) => 'r'.repeat(bytes),
    onSignal(next) {
      handler = next;
      return () => {};
    },
    log(line) {
      logs.push(line);
      if (over.stopOnBanner !== false && line.includes('The demo is running')) setImmediate(() => handler());
    },
    error: (line) => void errors.push(line),
  };
  return { deps, started, stopped, removed, seeded, logs, errors, signal: harnessRef.signal, exit: (label, code) => exits.get(label)?.(code) };
}

describe('runDemo', () => {
  test('seeds, starts the mock and the app, prints the banner and cleans up on a signal', async () => {
    const h = harness({ freePorts: (port) => port !== 3000 });
    const code = await runDemo([], h.deps);
    assert.equal(code, 0);
    assert.equal(h.seeded.length, 1);
    assert.equal(h.seeded[0]?.DATABASE_PATH, '/tmp/sent-demo-fake/demo.db');
    assert.equal(h.seeded[0]?.PORT, '3001');
    assert.deepEqual(h.started.map((s) => s.label), ['mock', 'app']);
    const [mock, app] = h.started;
    assert.deepEqual(mock?.args.slice(-1), ['--demo']);
    assert.ok(app?.args.includes('dev'));
    assert.deepEqual(app?.args.slice(-4), ['-p', '3001', '-H', '127.0.0.1']);
    assert.equal(mock?.env.MOCK_WEBHOOK_URL, 'http://127.0.0.1:3001/webhooks/sent');
    assert.equal(app?.env.SENT_BASE_URL, 'http://127.0.0.1:4010');
    assert.equal(app?.env.SENT_DM_API_KEY === 'sk_live_real', false);
    assert.ok(h.logs.some((line) => line.includes('127.0.0.1:3001/operator')));
    assert.deepEqual([...h.stopped].sort(), ['app', 'mock']);
    assert.deepEqual(h.removed, ['/tmp/sent-demo-fake']);
  });

  test('uses next start with --production when a build exists', async () => {
    const h = harness({ build: true });
    assert.equal(await runDemo(['--production'], h.deps), 0);
    assert.ok(h.started[1]?.args.includes('start'));
  });

  test('refuses --production without a build and starts nothing', async () => {
    const h = harness({ build: false });
    assert.equal(await runDemo(['--production'], h.deps), 1);
    assert.equal(h.started.length, 0);
    assert.match(h.errors.join('\n'), /npm run build/);
    assert.deepEqual(h.removed, []);
  });

  test('a child that exits before the app is healthy fails with its last output', async () => {
    const h = harness({ healthy: false });
    const original = h.deps.startProc;
    h.deps.startProc = (spec) => {
      const proc = original(spec);
      if (spec.label === 'app') {
        spec.onLine('Error: boom');
        setImmediate(() => h.exit('app', 1));
      }
      return proc;
    };
    assert.equal(await runDemo([], h.deps), 1);
    assert.match(h.errors.join('\n'), /Error: boom/);
    assert.match(h.errors.join('\n'), /--verbose/);
    assert.deepEqual([...h.stopped].sort(), ['app', 'mock']);
    assert.deepEqual(h.removed, ['/tmp/sent-demo-fake']);
  });

  test('a signal before the app is healthy stops quietly', async () => {
    const h = harness({ healthy: false });
    h.deps.now = () => 0;
    h.deps.sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.min(ms, 2)));
    setTimeout(() => h.signal(), 10);
    assert.equal(await runDemo([], h.deps), 0);
    assert.deepEqual(h.removed, ['/tmp/sent-demo-fake']);
    assert.deepEqual(h.errors, []);
  });

  test('a seed failure removes the temporary directory and starts nothing', async () => {
    const h = harness();
    h.deps.seed = async () => {
      throw new Error('disk full');
    };
    assert.equal(await runDemo([], h.deps), 1);
    assert.equal(h.started.length, 0);
    assert.deepEqual(h.removed, ['/tmp/sent-demo-fake']);
    assert.match(h.errors.join('\n'), /disk full/);
  });

  test('--help prints the usage and does nothing else', async () => {
    const h = harness();
    assert.equal(await runDemo(['--help'], h.deps), 0);
    assert.equal(h.started.length, 0);
    assert.match(h.logs.join('\n'), /npm run demo/);
  });
});
