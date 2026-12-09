import { pathToFileURL } from 'node:url';
import type { MessageStatus } from '../lib/client/types';
import { type Config, ConfigError, loadConfig } from '../src/config';
import { FINAL_STATUSES, type MessageRow, openStore, type TenantRow } from '../src/store';
import { reasonFor } from './demo-data';
import { messageEvent, type PostResult, postEvent, type WebhookEvent } from './demo-sign';

// Posts signed webhook events to the running app, so message statuses move without Sent.
// It reads the same database as the app to find the messages that are not final, then sends the
// steps that come next (queued, sent, delivered) for each one, signed with SENT_DM_WEBHOOK_SECRET.

export const WEBHOOK_PATH = '/webhooks/sent';
const SCAN_LIMIT = 500;
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]', '::1'];
const PROGRESS: readonly MessageStatus[] = ['sent', 'delivered', 'read'];
const DEFAULT_FAILURE_CODE = 'DELIVERY_003';

export type Target = 'delivered' | 'failed' | 'read';
const TARGETS: readonly Target[] = ['delivered', 'failed', 'read'];

export class SimulateError extends Error {}

export interface Args {
  help: boolean;
  url?: string;
  tenant?: string;
  status: Target;
  code?: string;
  allowRemote: boolean;
  problems: string[];
}

export function parseArgs(argv: string[]): Args {
  const args: Args = { help: false, status: 'delivered', allowRemote: false, problems: [] };
  for (let i = 0; i < argv.length; i++) {
    const [flag = '', inline] = (argv[i] as string).split(/=(.*)/s);
    const value = () => inline ?? argv[++i];
    switch (flag) {
      case '--help':
      case '-h':
        args.help = true;
        break;
      case '--allow-remote':
        args.allowRemote = true;
        break;
      case '--url':
      case '--tenant':
      case '--code': {
        const given = value();
        if (given === undefined || given.startsWith('--')) args.problems.push(`${flag} needs a value.`);
        else args[flag.slice(2) as 'url' | 'tenant' | 'code'] = given;
        break;
      }
      case '--status': {
        const given = value() as Target;
        if (TARGETS.includes(given)) args.status = given;
        else args.problems.push(`--status must be one of ${TARGETS.join(', ')}.`);
        break;
      }
      default:
        args.problems.push(`Unknown option: ${flag}`);
    }
  }
  if (args.code !== undefined) {
    if (args.status !== 'failed') args.problems.push('--code applies only with --status failed.');
    else if (!/^[A-Z]+_\d{3}$/.test(args.code)) args.problems.push('--code must look like DELIVERY_003.');
  }
  return args;
}

export const USAGE = `Usage:
  npm run simulate -- --url http://localhost:3000 [--tenant <name or id>] [--status delivered|failed|read] [--code DELIVERY_003]

Posts signed webhook events to the running app so message statuses move without Sent. For every message of the
tenant that is not final and has a Sent message id, it sends the next steps (queued, then sent, then delivered).

  --url URL            Address of the app. Default is http://localhost:<PORT>.
  --tenant NAME|ID     One tenant by name, short name or id. Default is every tenant that has a profile.
  --status STATUS      delivered (default), read (sent, delivered and read) or failed.
  --code CODE          Failure code with --status failed. Default ${DEFAULT_FAILURE_CODE}.
  --allow-remote       Allow a URL that is not localhost.
  --help               Show this text.

Needs the same .env as the app: the database settings and SENT_DM_WEBHOOK_SECRET.`;

// The app address as a webhook endpoint. Accepts the base address or the full webhook address.
export function webhookEndpoint(input: string, allowRemote: boolean): string {
  let url: URL;
  try {
    url = new URL(input.trim());
  } catch {
    throw new SimulateError(`"${input}" is not a valid URL. Use the address of the app, for example http://localhost:3000`);
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new SimulateError('The URL must start with http:// or https://.');
  if (url.username || url.password) throw new SimulateError('The URL must not contain credentials.');
  if (!allowRemote && !LOCAL_HOSTS.includes(url.hostname)) {
    throw new SimulateError(`${url.hostname} is not a local address. The simulator posts made up events, so it runs against a local app only. Add --allow-remote to send them anyway.`);
  }
  const base = url.pathname.replace(/\/+$/, '').replace(new RegExp(`${WEBHOOK_PATH}$`), '');
  return `${url.origin}${base}${WEBHOOK_PATH}`;
}

export function selectTenants(tenants: TenantRow[], query?: string): TenantRow[] {
  if (query === undefined) return tenants.filter((tenant) => tenant.profileId);
  const wanted = query.trim().toLowerCase();
  const found = tenants.find((t) => t.id === query.trim() || t.name.toLowerCase() === wanted || t.shortName.toLowerCase() === wanted);
  if (!found) {
    const names = tenants.map((t) => t.name).join(', ') || 'none';
    throw new SimulateError(`No tenant matches "${query}". Tenants in this database: ${names}.`);
  }
  if (!found.profileId) throw new SimulateError(`${found.name} has no Sent profile yet, so events cannot be attributed to it.`);
  return [found];
}

// The statuses to send for a message that is at `current`, ending at the target.
export function stepsFor(current: MessageStatus, target: Target): MessageStatus[] {
  if (target === 'failed') return FINAL_STATUSES.includes(current) ? [] : ['failed'];
  if (['failed', 'blocked', 'filtered', 'cancelled'].includes(current)) return [];
  const reached = PROGRESS.indexOf(current);
  return PROGRESS.slice(reached + 1, PROGRESS.indexOf(target) + 1);
}

export interface PlannedEvent {
  messageId: string;
  event: WebhookEvent;
}

// Pure. `messages` may be in any order, the plan is oldest first and one message's steps stay in order.
export function planEvents(tenant: Pick<TenantRow, 'profileId'>, messages: MessageRow[], options: { status: Target; code?: string }): PlannedEvent[] {
  const { profileId } = tenant;
  if (!profileId) return [];
  const code = options.code ?? DEFAULT_FAILURE_CODE;
  return [...messages]
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
    .flatMap((message) => {
      const sentMessageId = message.sentMessageId;
      if (!sentMessageId) return [];
      return stepsFor(message.status, options.status).map((status) => ({
        messageId: sentMessageId,
        event: messageEvent({
          messageId: sentMessageId,
          status,
          profileId,
          ...(status === 'failed' && { reasonCode: code, reason: reasonFor(code) }),
        }),
      }));
    });
}

export interface RunDeps {
  log?: (line: string) => void;
  error?: (line: string) => void;
  openStore?: typeof openStore;
  fetch?: typeof fetch;
}

const describe = (result: PostResult) => (result.status === null ? `no answer (${result.error})` : `HTTP ${result.status}`);

export async function run(argv: string[], env: NodeJS.ProcessEnv, deps: RunDeps = {}): Promise<number> {
  const log = deps.log ?? console.log;
  const error = deps.error ?? console.error;
  const args = parseArgs(argv);
  if (args.help) {
    log(USAGE);
    return 0;
  }
  if (args.problems.length > 0) {
    error(`${args.problems.join('\n')}\n\n${USAGE}`);
    return 1;
  }

  let config: Config;
  try {
    config = loadConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    error(`Cannot read the configuration:\n${err.problems.map((p) => `  - ${p}`).join('\n')}`);
    return 1;
  }
  if (!config.webhookSecret) {
    error('SENT_DM_WEBHOOK_SECRET is not set. The simulator signs its events with it, and the app rejects unsigned events. Set the same value for both.');
    return 1;
  }

  const store = await (deps.openStore ?? openStore)(config);
  try {
    const endpoint = webhookEndpoint(args.url ?? `http://localhost:${config.port}`, args.allowRemote);
    const tenants = selectTenants(await store.listTenants(), args.tenant);
    if (tenants.length === 0) {
      log('No tenant has a Sent profile yet. Run npm run seed:demo first, or create a tenant in the operator console.');
      return 0;
    }
    let sent = 0;
    let failed = 0;
    for (const tenant of tenants) {
      const events = planEvents(tenant, await store.recentMessages(tenant.id, SCAN_LIMIT), { status: args.status, code: args.code });
      if (events.length === 0) log(`${tenant.name}: no message to move.`);
      for (const { messageId, event } of events) {
        const result = await postEvent(endpoint, config.webhookSecret, event, { fetch: deps.fetch });
        const accepted = result.status !== null && result.status >= 200 && result.status < 300;
        if (accepted) sent++;
        else failed++;
        log(`${tenant.name}  ${event.event}  ${messageId}  ${describe(result)}`);
      }
    }
    log(`${sent} event${sent === 1 ? '' : 's'} accepted${failed > 0 ? `, ${failed} not accepted` : ''}.`);
    return failed > 0 ? 1 : 0;
  } catch (err) {
    if (err instanceof SimulateError) {
      error(err.message);
      return 1;
    }
    throw err;
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await run(process.argv.slice(2), process.env));
}
