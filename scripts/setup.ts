import SentDm from '@sentdm/sentdm';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setEnvValue } from './env-file';

const ROOT = fileURLToPath(new URL('..', import.meta.url));

export const WEBHOOK_PATH = '/webhooks/sent';
export const WEBHOOK_NAME = 'Multi-tenant messaging starter';

type WebhookCreateParams = Parameters<SentDm['webhooks']['create']>[0];
type WebhookRecord = { id?: string; endpoint_url?: string; signing_secret?: string | null };

export interface WebhookClient {
  webhooks: {
    create(params: WebhookCreateParams): PromiseLike<{ data?: WebhookRecord | null }>;
    list(): AsyncIterable<WebhookRecord>;
    delete(id: string): PromiseLike<unknown>;
  };
}

export class SetupError extends Error {}

export interface Registration {
  id: string;
  endpointUrl: string;
  signingSecret: string;
  replaced: number;
}

const LOCAL_HOSTS: Record<string, true> = { localhost: true, '127.0.0.1': true, '[::1]': true };

export function webhookEndpoint(input: string): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new SetupError(`"${input}" is not a valid URL. Use the public address of this app, for example https://platform.example.com`);
  }
  const local = LOCAL_HOSTS[url.hostname] === true;
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && local)) {
    throw new SetupError('The webhook URL must start with https://. Plain http is accepted only for localhost.');
  }
  if (url.username || url.password) throw new SetupError('The webhook URL must not contain credentials.');
  if (url.search || url.hash) throw new SetupError('Give the base address only, without a query string or fragment.');
  const base = url.pathname.replace(/\/+$/, '').replace(new RegExp(`${WEBHOOK_PATH}$`), '');
  return `${url.origin}${base}${WEBHOOK_PATH}`;
}

export async function registerWebhook(client: WebhookClient, publicUrl: string, options: { force?: boolean } = {}): Promise<Registration> {
  const endpointUrl = webhookEndpoint(publicUrl);

  const existing: WebhookRecord[] = [];
  for await (const webhook of client.webhooks.list()) {
    if (webhook.endpoint_url === endpointUrl && webhook.id) existing.push(webhook);
  }
  if (existing.length > 0 && !options.force) {
    throw new SetupError(
      `A webhook for ${endpointUrl} already exists. Sent shows a signing secret only when a webhook is created, so the old one cannot be read again. ` +
        'Run the command again with --force to replace it, or rotate the secret in the Sent dashboard.',
    );
  }
  for (const webhook of existing) await client.webhooks.delete(webhook.id as string);

  const response = await client.webhooks.create({
    display_name: WEBHOOK_NAME,
    endpoint_url: endpointUrl,
    event_types: ['message'],
    is_inheritable: true,
  });
  const created = response.data;
  if (!created?.id || !created.signing_secret) throw new SetupError('Sent created the webhook but did not return a signing secret.');
  return { id: created.id, endpointUrl: created.endpoint_url ?? endpointUrl, signingSecret: created.signing_secret, replaced: existing.length };
}

export interface Args {
  command: string | undefined;
  url: string | undefined;
  force: boolean;
  writeEnv: boolean;
}

export function parseArgs(argv: string[]): Args {
  const positional = argv.filter((arg) => !arg.startsWith('--'));
  return {
    command: positional[0],
    url: positional[1],
    force: argv.includes('--force'),
    writeEnv: argv.includes('--write-env'),
  };
}

export const USAGE = `Usage:
  npm run setup:webhook -- <public-url> [--force] [--write-env]

  <public-url>  The public address of this app, for example https://platform.example.com
  --force       Replace an existing webhook for the same address
  --write-env   Also save the signing secret to .env as SENT_DM_WEBHOOK_SECRET`;

export interface RunDeps {
  createClient?: (apiKey: string) => WebhookClient;
  log?: (line: string) => void;
  error?: (line: string) => void;
  envFile?: string;
}

export async function run(argv: string[], env: Record<string, string | undefined>, deps: RunDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const createClient = deps.createClient ?? ((apiKey: string) => new SentDm({ apiKey }) as unknown as WebhookClient);
  const args = parseArgs(argv);

  if (args.command !== 'webhook' || !args.url) {
    error(USAGE);
    return 1;
  }
  const apiKey = env.SENT_DM_API_KEY;
  if (!apiKey) {
    error('SENT_DM_API_KEY is not set. Add the organization key to .env first.');
    return 1;
  }

  try {
    const result = await registerWebhook(createClient(apiKey), args.url, { force: args.force });
    log(`Webhook registered: ${result.endpointUrl}`);
    if (result.replaced > 0) log(`Replaced ${result.replaced} existing webhook${result.replaced === 1 ? '' : 's'} for this address.`);
    log('It receives message events for the organization and for every sender profile.');
    if (args.writeEnv) {
      setEnvValue(deps.envFile ?? join(ROOT, '.env'), 'SENT_DM_WEBHOOK_SECRET', result.signingSecret);
      log('The signing secret was saved to .env as SENT_DM_WEBHOOK_SECRET.');
    }
    log('');
    log('Signing secret (shown once, Sent does not show it again):');
    log(`  ${result.signingSecret}`);
    log('');
    log('Put it in .env, or in your host settings, as:');
    log('  SENT_DM_WEBHOOK_SECRET=<the secret above>');
    log('Then restart the app. Without it, POST /webhooks/sent answers 503.');
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    error(message.split(apiKey).join('[redacted]'));
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await run(process.argv.slice(2), process.env));
}
