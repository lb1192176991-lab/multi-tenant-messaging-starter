const PLACEHOLDER_PREFIX = 'change-me';

export interface Config {
  port: number;
  sentApiKeySet: boolean;
  webhookSecret: string;
  sandbox: boolean;
  operatorPassword: string;
  sessionSecret: string;
  platformName: string;
  defaultCountryCode: string;
  homeCountry: string;
  databasePath: string;
  databaseUrl: string;
  trustProxy: boolean | number | string;
  sendsPerHourPerTenant: number;
  maxRecipients: number;
  maxTextLength: number;
  privacyUrl: string;
  termsUrl: string;
  // The public address of this app, https, without a trailing slash. Empty when unset.
  publicBaseUrl: string;
}

export class ConfigError extends Error {
  constructor(readonly problems: string[]) {
    super(problems.join('\n'));
  }
}

export const MAX_TEXT_LENGTH = 1000;
const MAX_PLATFORM_NAME = 60;

export const VERCEL_DATABASE_MESSAGE =
  'Cannot start: Vercel does not keep files between requests, so set DATABASE_URL to a Postgres database, for example one from the Vercel Storage tab.';

// Problems that do not stop the app but are worth showing at startup.
export function configWarnings(config: Pick<Config, 'webhookSecret' | 'operatorPassword'>): string[] {
  const warnings: string[] = [];
  if (!config.webhookSecret) warnings.push('SENT_DM_WEBHOOK_SECRET is not set, so webhooks are rejected with 503 until it is.');
  if (config.operatorPassword.length < 12) warnings.push('OPERATOR_PASSWORD is shorter than 12 characters. A longer passphrase is safer.');
  return warnings;
}

const PUBLIC_BASE_URL_HINT = 'PUBLIC_BASE_URL must be an https:// address such as https://app.example.com, without credentials, query or fragment. http:// is accepted only for localhost';

// The address Sent can reach this app on. Returns it without a trailing slash, or an empty text after recording a problem.
function parsePublicBaseUrl(raw: string | undefined, problems: string[]): string {
  if (raw === undefined) return '';
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    problems.push(PUBLIC_BASE_URL_HINT);
    return '';
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const schemeOk = url.protocol === 'https:' || (url.protocol === 'http:' && local);
  if (!schemeOk || url.username || url.password || url.search || url.hash) {
    problems.push(PUBLIC_BASE_URL_HINT);
    return '';
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const problems: string[] = [];
  const value = (name: string) => env[name]?.trim() || undefined;

  const required = (name: string, hint: string) => {
    const found = value(name) ?? '';
    if (!found) problems.push(`${name} is not set. ${hint}`);
    return found;
  };

  const integer = (name: string, fallback: number, min: number, max: number, hint: string) => {
    const raw = value(name);
    if (raw === undefined) return fallback;
    const parsed = Number(raw);
    if (!/^\d+$/.test(raw) || parsed < min || parsed > max) {
      problems.push(`${name} must be a whole number between ${min} and ${max}${hint}, got "${raw}"`);
      return fallback;
    }
    return parsed;
  };

  const sentApiKey = required('SENT_DM_API_KEY', 'Create an organization key at https://app.sent.dm/dashboard/api-keys');
  const operatorPassword = required('OPERATOR_PASSWORD', 'It is the password for the operator sign in, at least 8 characters');
  if (operatorPassword && operatorPassword.length < 8) problems.push('OPERATOR_PASSWORD must be at least 8 characters');
  if (operatorPassword.toLowerCase().startsWith(PLACEHOLDER_PREFIX)) problems.push('OPERATOR_PASSWORD is still the example value from .env.example. Choose your own password');

  const sessionSecret = required('SESSION_SECRET', 'Generate one with: openssl rand -base64 48');
  if (sessionSecret && sessionSecret.length < 32) problems.push('SESSION_SECRET must be at least 32 characters, for example the output of: openssl rand -base64 48');
  if (sessionSecret.toLowerCase().startsWith(PLACEHOLDER_PREFIX)) problems.push('SESSION_SECRET is still the example value from .env.example. Generate one with: openssl rand -base64 48');

  const port = integer('PORT', 3000, 1, 65535, '');
  const sendsPerHourPerTenant = integer('SENDS_PER_HOUR_PER_TENANT', 200, 1, 1_000_000, '');
  const maxRecipients = integer('MAX_RECIPIENTS_PER_SEND', 50, 1, 1000, '');

  const platformName = value('PLATFORM_NAME') ?? 'Northwind Messaging';
  if (platformName.length > MAX_PLATFORM_NAME) problems.push(`PLATFORM_NAME must be ${MAX_PLATFORM_NAME} characters or fewer`);

  const defaultCountryCode = value('DEFAULT_COUNTRY_CODE') ?? '+1';
  if (!/^\+[1-9]\d{0,2}$/.test(defaultCountryCode)) problems.push(`DEFAULT_COUNTRY_CODE must look like +1 or +44, got "${defaultCountryCode}"`);

  const homeCountry = (value('HOME_COUNTRY') ?? 'US').toUpperCase();
  if (!/^[A-Z]{2}$/.test(homeCountry)) problems.push(`HOME_COUNTRY must be a two letter ISO country code such as US, got "${value('HOME_COUNTRY')}"`);

  const databaseUrl = value('DATABASE_URL') ?? value('POSTGRES_URL') ?? '';
  if (databaseUrl && !/^postgres(ql)?:\/\//.test(databaseUrl)) problems.push('DATABASE_URL must be a Postgres connection string that starts with postgres:// or postgresql://');
  if (env.VERCEL && !databaseUrl) problems.push(VERCEL_DATABASE_MESSAGE);

  const link = (name: string) => {
    const found = value(name) ?? '';
    if (found && !/^https?:\/\/\S+$/.test(found)) problems.push(`${name} must be a web address that starts with http:// or https://`);
    return found;
  };
  const privacyUrl = link('PRIVACY_URL');
  const termsUrl = link('TERMS_URL');

  const publicBaseUrl = parsePublicBaseUrl(value('PUBLIC_BASE_URL'), problems);

  const proxy = value('TRUST_PROXY') ?? '';
  const trustProxy: boolean | number | string = proxy === '' || proxy === 'false' ? false : proxy === 'true' ? true : /^\d+$/.test(proxy) ? Number(proxy) : proxy;

  if (problems.length > 0) throw new ConfigError(problems);

  return {
    port,
    sentApiKeySet: sentApiKey !== '',
    webhookSecret: value('SENT_DM_WEBHOOK_SECRET') ?? '',
    sandbox: value('SENT_SANDBOX') === 'true',
    operatorPassword,
    sessionSecret,
    platformName,
    defaultCountryCode,
    homeCountry,
    databasePath: value('DATABASE_PATH') ?? './data/platform.db',
    databaseUrl,
    trustProxy,
    sendsPerHourPerTenant,
    maxRecipients,
    maxTextLength: MAX_TEXT_LENGTH,
    privacyUrl,
    termsUrl,
    publicBaseUrl,
  };
}
