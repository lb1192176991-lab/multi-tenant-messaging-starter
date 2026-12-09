import SentDm from '@sentdm/sentdm';
import { type Api, createApi } from './api';
import { type Config, ConfigError, configWarnings, loadConfig, VERCEL_DATABASE_MESSAGE } from './config';
import { errorMessage } from './errors';
import { createSent, type Sent } from './sent';
import { createSessionCodec, type SessionCodec } from './sessions';
import { openStore, type Store } from './store';

export class StartupError extends Error {}

export interface Runtime {
  config: Config;
  store: Store;
  sent: Sent;
  sessions: SessionCodec;
  api: Api;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env): Config {
  try {
    return loadConfig(env);
  } catch (err) {
    if (!(err instanceof ConfigError)) throw err;
    const problems = err.problems.map((p) => `  - ${p}`).join('\n');
    throw new StartupError(`Cannot start, fix the configuration:\n${problems}\n\nSee .env.example for every setting.`);
  }
}

export function startupNotices(config: Config): string[] {
  const notices = configWarnings(config).map((warning) => `Warning: ${warning}`);
  if (config.sandbox) {
    notices.push('Sandbox mode is on: Sent answers with sample data and nothing is delivered. Set SENT_SANDBOX=false to send real messages.');
  }
  return notices;
}

export async function createRuntime(env: NodeJS.ProcessEnv = process.env): Promise<Runtime> {
  const config = readConfig(env);
  if (env.VERCEL && !config.databaseUrl) throw new StartupError(VERCEL_DATABASE_MESSAGE);

  let store: Store;
  try {
    store = await openStore(config);
  } catch (err) {
    const target = config.databaseUrl ? 'DATABASE_URL' : config.databasePath;
    throw new StartupError(`Cannot open the database at ${target}: ${errorMessage(err)}. Check the setting and that the database is reachable and writable.`);
  }

  for (const notice of startupNotices(config)) console.warn(notice);

  const sent = createSent(config, new SentDm({ apiKey: env.SENT_DM_API_KEY, timeout: 15_000 }));
  const api = createApi({ store, sent, config, now: Date.now });
  return { config, store, sent, sessions: createSessionCodec(config.sessionSecret, config.operatorPassword), api };
}
