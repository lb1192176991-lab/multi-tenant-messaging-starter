import type { ApiErrorBody, TenantSummary } from './types';

const asRecord = (value: unknown): Record<string, unknown> => (typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {});
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly fix: string | undefined;
  readonly body: Partial<ApiErrorBody> & Record<string, unknown>;

  constructor(status: number, body: unknown) {
    const fields = asRecord(body);
    super(text(fields.error) ?? `The request failed (${status}).`);
    this.name = 'ApiError';
    this.status = status;
    this.code = text(fields.code);
    this.fix = text(fields.fix);
    this.body = fields;
  }
}

export function failedTenantOf(error: unknown): TenantSummary | null {
  if (!(error instanceof ApiError)) return null;
  const tenant = asRecord(error.body.tenant);
  return typeof tenant.id === 'string' ? (tenant as unknown as TenantSummary) : null;
}

const KEEP_ON_401 = new Set(['/api/operator/login', '/api/tenant/login', '/api/tenant/password']);

// Where a request that answered 401 sends the browser, or null when the 401 is an answer to a sign in or password check.
// The expired flag lets the sign in page say why the person is back there.
export function expiredSessionTarget(path: string): string | null {
  if (KEEP_ON_401.has(path)) return null;
  if (path.startsWith('/api/operator/')) return '/operator?expired=1';
  if (path.startsWith('/api/tenant/')) return '/tenant/login?expired=1';
  return null;
}

function leaveExpiredSession(path: string): void {
  const target = expiredSessionTarget(path);
  if (target) window.location.href = target;
}

interface RequestOptions {
  method?: 'GET' | 'POST' | 'DELETE';
  body?: unknown;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? 'GET';
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      cache: 'no-store',
      ...(method !== 'GET' && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options.body ?? {}) }),
    });
  } catch {
    throw new Error('Cannot reach the server. Check the connection and try again.');
  }
  const body: unknown = await response.json().catch(() => ({}));
  if (response.status === 401) leaveExpiredSession(path);
  if (!response.ok) throw new ApiError(response.status, body);
  return body as T;
}
