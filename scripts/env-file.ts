import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const KEY = /^[A-Z][A-Z0-9_]*$/;

// A value that is safe on one line of .env. Quotes it when it holds a space, a hash or a dollar sign, which
// dotenv readers would otherwise treat as a comment or an expansion.
export function formatEnvValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error('An environment value cannot contain a line break.');
  if (!/[\s#$"'`\\]/.test(value)) return value;
  if (value.includes("'")) throw new Error('A value with a single quote cannot be written safely. Edit .env by hand.');
  return `'${value}'`;
}

// Pure: sets `key` in the text of an env file, replacing its line or adding one at the end.
export function replaceEnvValue(current: string, key: string, value: string): string {
  if (!KEY.test(key)) throw new Error(`Invalid environment variable name: ${key}`);
  if (/[\r\n]/.test(value)) throw new Error('An environment value cannot contain a line break.');
  const line = `${key}=${value}`;
  const pattern = new RegExp(`^${key}=.*$`, 'm');
  const separator = current.endsWith('\n') || !current ? '' : '\n';
  return pattern.test(current) ? current.replace(pattern, () => line) : `${current}${separator}${line}\n`;
}

export function setEnvValue(file: string, key: string, value: string) {
  const current = existsSync(file) ? readFileSync(file, 'utf8') : '';
  writeFileSync(file, replaceEnvValue(current, key, value), { mode: 0o600 });
  chmodSync(file, 0o600);
}
