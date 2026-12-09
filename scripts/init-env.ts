import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { formatEnvValue, replaceEnvValue } from './env-file';

// npm run init: writes .env from .env.example for a real setup. It asks nothing, generates the secrets
// that can be generated and never prints a secret or the API key.

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export class InitError extends Error {}

export const USAGE = `Usage:
  npm run init [-- --api-key <key>] [-- --operator-password <password>] [-- --public-url <https address>]
               [-- --database-url <postgres url>] [-- --live] [-- --force]

Creates .env from .env.example. The run asks nothing.

  --api-key            Organization API key from the Sent dashboard. A flag stays in the shell history, so the variable
                       SENT_DM_API_KEY of the calling environment is the safer way, and it is used when the flag is missing. When both are missing, the value stays empty.
  --operator-password  Password of the operator console, at least 8 characters. Generated when missing.
  --public-url         Public https address of the app, written to PUBLIC_BASE_URL.
  --database-url       Postgres connection string, written to DATABASE_URL. Without it SQLite is used.
  --live               Set SENT_SANDBOX=false so messages are delivered. Without it sandbox mode stays on.
  --force              Replace an existing .env.
  --help               Show this text.

SESSION_SECRET is always generated. SENT_DM_WEBHOOK_SECRET stays empty until "npm run setup:webhook" creates it.
The file is written with owner-only permissions (600). Secrets are never printed.`;

export interface InitValues {
  apiKey?: string;
  operatorPassword?: string;
  publicUrl?: string;
  databaseUrl?: string;
  live: boolean;
  // Random generator, injected by tests.
  random?: (bytes: number) => string;
}

export interface InitResult {
  text: string;
  // Settings that were generated, set from a flag, and left empty.
  generated: string[];
  provided: string[];
  empty: string[];
}

const base64 = (bytes: number) => randomBytes(bytes).toString('base64');

// A readable password that is safe unquoted in a .env file: 24 characters of letters and digits.
function generatedPassword(random: (bytes: number) => string): string {
  return random(24).replace(/[^A-Za-z0-9]/g, '').slice(0, 24).padEnd(24, 'x');
}

function checkPublicUrl(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InitError(`--public-url "${value}" is not a valid address. Use something like https://app.example.com`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && local)) || url.username || url.password || url.search || url.hash) {
    throw new InitError('--public-url must be an https:// address such as https://app.example.com, without credentials, query or fragment. http:// is accepted only for localhost.');
  }
}

// Pure: the text of .env for the text of .env.example and the chosen values.
export function buildEnvText(template: string, values: InitValues): InitResult {
  const random = values.random ?? base64;
  const generated: string[] = [];
  const provided: string[] = [];
  const empty: string[] = [];
  let text = template;
  const set = (key: string, value: string) => {
    text = replaceEnvValue(text, key, formatEnvValue(value));
  };

  const apiKey = values.apiKey?.trim();
  if (apiKey) {
    set('SENT_DM_API_KEY', apiKey);
    provided.push('SENT_DM_API_KEY');
  } else {
    set('SENT_DM_API_KEY', '');
    empty.push('SENT_DM_API_KEY');
  }

  set('SENT_SANDBOX', values.live ? 'false' : 'true');
  provided.push('SENT_SANDBOX');

  const password = values.operatorPassword?.trim();
  if (password) {
    if (password.length < 8) throw new InitError('--operator-password must be at least 8 characters.');
    set('OPERATOR_PASSWORD', password);
    provided.push('OPERATOR_PASSWORD');
  } else {
    set('OPERATOR_PASSWORD', generatedPassword(random));
    generated.push('OPERATOR_PASSWORD');
  }

  set('SESSION_SECRET', random(48));
  generated.push('SESSION_SECRET');

  const publicUrl = values.publicUrl?.trim();
  if (publicUrl) {
    checkPublicUrl(publicUrl);
    set('PUBLIC_BASE_URL', publicUrl.replace(/\/+$/, ''));
    provided.push('PUBLIC_BASE_URL');
  } else {
    empty.push('PUBLIC_BASE_URL');
  }

  const databaseUrl = values.databaseUrl?.trim();
  if (databaseUrl) {
    if (!/^postgres(ql)?:\/\//.test(databaseUrl)) throw new InitError('--database-url must be a Postgres connection string that starts with postgres:// or postgresql://');
    set('DATABASE_URL', databaseUrl);
    provided.push('DATABASE_URL');
  }

  empty.push('SENT_DM_WEBHOOK_SECRET');
  return { text, generated, provided, empty };
}

export function nextSteps(result: Pick<InitResult, 'empty'>, live: boolean): string[] {
  const steps: string[] = [];
  if (result.empty.includes('SENT_DM_API_KEY')) steps.push('Set SENT_DM_API_KEY in .env (organization key from https://app.sent.dm/dashboard/api-keys).');
  steps.push('Run "npm run dev" (or "npm run build" and "npm start") and open /operator/setup.');
  steps.push('Run "npm run setup:webhook -- https://your-public-url" to create the webhook and fill SENT_DM_WEBHOOK_SECRET.');
  if (!live) steps.push('Sandbox mode is on: nothing is delivered. Run "npm run init -- --force --live" or set SENT_SANDBOX=false when you are ready to send.');
  return steps;
}

const FLAGS = {
  'api-key': { type: 'string' },
  'operator-password': { type: 'string' },
  'public-url': { type: 'string' },
  'database-url': { type: 'string' },
  live: { type: 'boolean' },
  force: { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
} as const;

function readFlags(argv: string[]) {
  return parseArgs({ args: argv, options: FLAGS, allowPositionals: false }).values;
}

export interface RunDeps {
  root?: string;
  log?: (line: string) => void;
  error?: (line: string) => void;
  random?: (bytes: number) => string;
}

export function run(argv: string[], env: NodeJS.ProcessEnv, deps: RunDeps = {}): number {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const root = deps.root ?? ROOT;

  let values: ReturnType<typeof readFlags>;
  try {
    values = readFlags(argv);
  } catch (err) {
    error(`${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    return 1;
  }
  if (values.help) {
    log(USAGE);
    return 0;
  }

  const target = join(root, '.env');
  const templatePath = join(root, '.env.example');
  if (existsSync(target) && !values.force) {
    error('.env already exists, so nothing was changed. Edit it by hand, or run "npm run init -- --force" to replace it.');
    return 1;
  }
  if (!existsSync(templatePath)) {
    error('.env.example was not found next to package.json.');
    return 1;
  }

  try {
    const result = buildEnvText(readFileSync(templatePath, 'utf8'), {
      apiKey: values['api-key'] ?? env.SENT_DM_API_KEY,
      operatorPassword: values['operator-password'],
      publicUrl: values['public-url'],
      databaseUrl: values['database-url'],
      live: values.live === true,
      random: deps.random,
    });
    writeFileSync(target, result.text, { mode: 0o600 });
    chmodSync(target, 0o600);

    log(`Wrote ${target} (owner-only permissions).`);
    log(`  Generated:  ${result.generated.join(', ')}`);
    if (result.provided.length > 0) log(`  Set:        ${result.provided.join(', ')}`);
    log(`  Still empty: ${result.empty.join(', ')}`);
    log('Secrets and the API key are not printed. Read the generated operator password from .env.');
    log('');
    log('Next:');
    for (const [index, step] of nextSteps(result, values.live === true).entries()) log(`  ${index + 1}. ${step}`);
    return 0;
  } catch (err) {
    if (err instanceof InitError || (err instanceof Error && /line break/.test(err.message))) {
      error(err.message);
      return 1;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(run(process.argv.slice(2), process.env));
}
