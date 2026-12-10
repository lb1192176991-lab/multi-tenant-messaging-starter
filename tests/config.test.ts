import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { ConfigError, configWarnings, loadConfig } from '../src/config';

const valid = (over: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  SENT_DM_API_KEY: 'test-organization-key',
  OPERATOR_PASSWORD: 'operator-password-1',
  SESSION_SECRET: 'x'.repeat(32),
  ...over,
});

const problemsOf = (env: NodeJS.ProcessEnv): string[] => {
  try {
    loadConfig(env);
  } catch (err) {
    assert.ok(err instanceof ConfigError);
    return err.problems;
  }
  assert.fail('expected a ConfigError');
};

describe('loadConfig', () => {
  test('applies every default', () => {
    assert.deepEqual(loadConfig(valid()), {
      port: 3000,
      sentApiKeySet: true,
      webhookSecret: '',
      sandbox: false,
      operatorPassword: 'operator-password-1',
      sessionSecret: 'x'.repeat(32),
      platformName: 'Northwind Messaging',
      defaultCountryCode: '+1',
      homeCountry: 'US',
      databasePath: './data/platform.db',
      databaseUrl: '',
      trustProxy: false,
      sendsPerHourPerTenant: 200,
      maxRecipients: 50,
      maxTextLength: 1000,
      privacyUrl: '',
      termsUrl: '',
      publicBaseUrl: '',
    });
  });

  test('reads every setting', () => {
    const config = loadConfig(
      valid({
        SENT_DM_WEBHOOK_SECRET: 'whsec_test',
        SENT_SANDBOX: 'true',
        PLATFORM_NAME: 'Harbor Platform',
        DEFAULT_COUNTRY_CODE: '+44',
        HOME_COUNTRY: 'gb',
        PORT: '8080',
        DATABASE_PATH: '/tmp/x.db',
        DATABASE_URL: 'postgresql://localhost/db',
        TRUST_PROXY: '2',
        SENDS_PER_HOUR_PER_TENANT: '10',
        MAX_RECIPIENTS_PER_SEND: '1000',
        PRIVACY_URL: 'https://example.com/privacy',
        TERMS_URL: 'https://example.com/terms',
      }),
    );
    assert.equal(config.webhookSecret, 'whsec_test');
    assert.equal(config.sandbox, true);
    assert.equal(config.platformName, 'Harbor Platform');
    assert.equal(config.defaultCountryCode, '+44');
    assert.equal(config.homeCountry, 'GB');
    assert.equal(config.port, 8080);
    assert.equal(config.databasePath, '/tmp/x.db');
    assert.equal(config.databaseUrl, 'postgresql://localhost/db');
    assert.equal(config.trustProxy, 2);
    assert.equal(config.sendsPerHourPerTenant, 10);
    assert.equal(config.maxRecipients, 1000);
    assert.equal(config.privacyUrl, 'https://example.com/privacy');
  });

  test('POSTGRES_URL is used when DATABASE_URL is absent, and DATABASE_URL wins', () => {
    assert.equal(loadConfig(valid({ POSTGRES_URL: 'postgres://localhost/a' })).databaseUrl, 'postgres://localhost/a');
    assert.equal(loadConfig(valid({ POSTGRES_URL: 'postgres://localhost/a', DATABASE_URL: 'postgres://localhost/b' })).databaseUrl, 'postgres://localhost/b');
  });

  test('sandbox is on only for the exact text true', () => {
    assert.equal(loadConfig(valid({ SENT_SANDBOX: 'yes' })).sandbox, false);
    assert.equal(loadConfig(valid({ SENT_SANDBOX: 'false' })).sandbox, false);
  });

  test('blank values count as unset', () => {
    const config = loadConfig(valid({ PORT: '  ', PLATFORM_NAME: '', HOME_COUNTRY: ' ' }));
    assert.equal(config.port, 3000);
    assert.equal(config.platformName, 'Northwind Messaging');
    assert.equal(config.homeCountry, 'US');
  });

  test('trust proxy accepts true, false, a number or a list', () => {
    assert.equal(loadConfig(valid({ TRUST_PROXY: 'true' })).trustProxy, true);
    assert.equal(loadConfig(valid({ TRUST_PROXY: 'false' })).trustProxy, false);
    assert.equal(loadConfig(valid({ TRUST_PROXY: '1' })).trustProxy, 1);
    assert.equal(loadConfig(valid({ TRUST_PROXY: 'loopback' })).trustProxy, 'loopback');
  });

  describe('problems', () => {
    test('a missing organization key', () => {
      const [problem] = problemsOf(valid({ SENT_DM_API_KEY: '' }));
      assert.match(problem ?? '', /SENT_DM_API_KEY is not set/);
    });

    test('a missing operator password', () => {
      assert.match(problemsOf(valid({ OPERATOR_PASSWORD: '' })).join('\n'), /OPERATOR_PASSWORD is not set/);
    });

    test('an operator password under 8 characters', () => {
      assert.deepEqual(problemsOf(valid({ OPERATOR_PASSWORD: 'short' })), ['OPERATOR_PASSWORD must be at least 8 characters']);
    });

    test('a missing session secret', () => {
      assert.match(problemsOf(valid({ SESSION_SECRET: '' })).join('\n'), /SESSION_SECRET is not set/);
    });

    test('a session secret under 32 characters', () => {
      assert.match(problemsOf(valid({ SESSION_SECRET: 'x'.repeat(31) })).join('\n'), /SESSION_SECRET must be at least 32 characters/);
      assert.equal(loadConfig(valid({ SESSION_SECRET: 'x'.repeat(32) })).sessionSecret.length, 32);
    });

    test('the placeholder values from .env.example are refused', () => {
      const problems = problemsOf(valid({ OPERATOR_PASSWORD: 'change-me-before-first-use', SESSION_SECRET: 'change-me-run-openssl-rand-base64-48' })).join('\n');
      assert.match(problems, /OPERATOR_PASSWORD is still the example value/);
      assert.match(problems, /SESSION_SECRET is still the example value/);
    });

    for (const port of ['0', '65536', 'abc', '3000.5', '-1']) {
      test(`PORT ${port}`, () => {
        assert.match(problemsOf(valid({ PORT: port })).join('\n'), /PORT must be a whole number between 1 and 65535/);
      });
    }

    for (const value of ['0', '-5', 'many', '1.5']) {
      test(`SENDS_PER_HOUR_PER_TENANT ${value}`, () => {
        assert.match(problemsOf(valid({ SENDS_PER_HOUR_PER_TENANT: value })).join('\n'), /SENDS_PER_HOUR_PER_TENANT must be a whole number/);
      });
    }

    for (const value of ['0', '1001', 'x']) {
      test(`MAX_RECIPIENTS_PER_SEND ${value}`, () => {
        assert.match(problemsOf(valid({ MAX_RECIPIENTS_PER_SEND: value })).join('\n'), /MAX_RECIPIENTS_PER_SEND must be a whole number between 1 and 1000/);
      });
    }

    test('MAX_RECIPIENTS_PER_SEND accepts both ends', () => {
      assert.equal(loadConfig(valid({ MAX_RECIPIENTS_PER_SEND: '1' })).maxRecipients, 1);
      assert.equal(loadConfig(valid({ MAX_RECIPIENTS_PER_SEND: '1000' })).maxRecipients, 1000);
    });

    for (const code of ['1', '+', '+0', '+1234', '++1', 'US']) {
      test(`DEFAULT_COUNTRY_CODE ${code}`, () => {
        assert.match(problemsOf(valid({ DEFAULT_COUNTRY_CODE: code })).join('\n'), /DEFAULT_COUNTRY_CODE must look like/);
      });
    }

    for (const country of ['USA', 'U', '12', 'U1']) {
      test(`HOME_COUNTRY ${country}`, () => {
        assert.match(problemsOf(valid({ HOME_COUNTRY: country })).join('\n'), /HOME_COUNTRY must be a two letter ISO country code/);
      });
    }

    test('a database URL that is not Postgres', () => {
      assert.match(problemsOf(valid({ DATABASE_URL: 'mysql://localhost/db' })).join('\n'), /DATABASE_URL must be a Postgres connection string/);
    });

    test('links must be web addresses', () => {
      const problems = problemsOf(valid({ PRIVACY_URL: 'privacy', TERMS_URL: 'ftp://x' }));
      assert.equal(problems.length, 2);
      assert.match(problems[0] ?? '', /PRIVACY_URL/);
      assert.match(problems[1] ?? '', /TERMS_URL/);
    });

    test('a platform name over 60 characters', () => {
      assert.match(problemsOf(valid({ PLATFORM_NAME: 'n'.repeat(61) })).join('\n'), /PLATFORM_NAME must be 60 characters or fewer/);
    });

    test('Vercel without a database URL fails with a clear message', () => {
      assert.match(problemsOf(valid({ VERCEL: '1' })).join('\n'), /Vercel does not keep files between requests, so set DATABASE_URL/);
    });

    test('Vercel with a database URL is fine', () => {
      assert.equal(loadConfig(valid({ VERCEL: '1', POSTGRES_URL: 'postgres://localhost/x' })).databaseUrl, 'postgres://localhost/x');
    });

    test('every problem is listed in one error', () => {
      const error = (() => {
        try {
          loadConfig({ PORT: 'x', HOME_COUNTRY: 'USA', VERCEL: '1' });
        } catch (err) {
          return err as ConfigError;
        }
        throw new Error('expected an error');
      })();
      assert.ok(error instanceof ConfigError);
      assert.equal(error.problems.length, 6);
      assert.equal(error.message, error.problems.join('\n'));
    });
  });

  describe('PUBLIC_BASE_URL', () => {
    const base = (value: string) => loadConfig(valid({ PUBLIC_BASE_URL: value })).publicBaseUrl;

    test('is empty when unset or blank', () => {
      assert.equal(loadConfig(valid()).publicBaseUrl, '');
      assert.equal(base('   '), '');
    });

    test('accepts an https address and drops the trailing slash', () => {
      assert.equal(base('https://app.example.com/'), 'https://app.example.com');
      assert.equal(base('https://app.example.com'), 'https://app.example.com');
    });

    test('keeps a base path without its trailing slash', () => {
      assert.equal(base('https://example.com/messaging/'), 'https://example.com/messaging');
    });

    test('accepts http only for localhost', () => {
      assert.equal(base('http://localhost:3000'), 'http://localhost:3000');
      assert.equal(base('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
      assert.match(problemsOf(valid({ PUBLIC_BASE_URL: 'http://app.example.com' })).join('\n'), /PUBLIC_BASE_URL must be an https/);
    });

    test('refuses text that is not an address', () => {
      assert.match(problemsOf(valid({ PUBLIC_BASE_URL: 'app.example.com' })).join('\n'), /PUBLIC_BASE_URL/);
      assert.match(problemsOf(valid({ PUBLIC_BASE_URL: 'ftp://app.example.com' })).join('\n'), /PUBLIC_BASE_URL/);
    });

    test('refuses credentials, a query and a fragment', () => {
      for (const value of ['https://user:pass@app.example.com', 'https://app.example.com/?a=1', 'https://app.example.com/#x']) {
        assert.match(problemsOf(valid({ PUBLIC_BASE_URL: value })).join('\n'), /PUBLIC_BASE_URL/, value);
      }
    });
  });

  test('the environment argument is used, not process.env', () => {
    const before = process.env.SENT_DM_API_KEY;
    process.env.SENT_DM_API_KEY = 'from-process';
    try {
      assert.match(problemsOf({}).join('\n'), /SENT_DM_API_KEY is not set/);
    } finally {
      if (before === undefined) delete process.env.SENT_DM_API_KEY;
      else process.env.SENT_DM_API_KEY = before;
    }
  });
});

describe('configWarnings', () => {
  test('warns about a missing webhook secret and a short operator password', () => {
    const warnings = configWarnings(loadConfig(valid({ OPERATOR_PASSWORD: 'eightchr' })));
    assert.equal(warnings.length, 2);
    assert.match(warnings[0] ?? '', /SENT_DM_WEBHOOK_SECRET/);
    assert.match(warnings[1] ?? '', /OPERATOR_PASSWORD/);
  });

  test('stays quiet for a complete setup', () => {
    assert.deepEqual(configWarnings(loadConfig(valid({ SENT_DM_WEBHOOK_SECRET: 'whsec_test', OPERATOR_PASSWORD: 'twelve-chars!' }))), []);
  });

  test('12 characters is the threshold', () => {
    assert.equal(configWarnings({ webhookSecret: 'x', operatorPassword: 'a'.repeat(11) }).length, 1);
    assert.equal(configWarnings({ webhookSecret: 'x', operatorPassword: 'a'.repeat(12) }).length, 0);
  });
});
