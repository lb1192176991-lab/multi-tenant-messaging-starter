export const MAX_BODY_BYTES = 100_000;

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const TOO_LARGE = 'The request is too large.';

// Reads the body as text and stops at MAX_BODY_BYTES while streaming, so a chunked body is never buffered whole.
export async function readText(req: Request): Promise<string> {
  const declared = Number(req.headers.get('content-length') ?? 0);
  if (declared > MAX_BODY_BYTES) throw new HttpError(413, TOO_LARGE);
  if (!req.body) return '';
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new HttpError(413, TOO_LARGE);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readJson(req: Request): Promise<Record<string, unknown>> {
  const text = await readText(req);
  if (text.trim() === '') return {};
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    throw new HttpError(400, 'The request body is not valid JSON.');
  }
}

export const UNKNOWN_ADDRESS = 'unknown';

// The client address, or UNKNOWN_ADDRESS when it cannot be told. TRUST_PROXY must be a positive whole number: the count
// of proxies that append to X-Forwarded-For. The entry that many places from the right is the one the outermost trusted
// proxy wrote. Entries further left are client controlled and are never used, so a header with fewer entries than the
// count is unknown. X-Real-IP is not read.
export function clientAddress(req: Request, trustProxy: boolean | number | string): string {
  if (typeof trustProxy !== 'number' || !Number.isSafeInteger(trustProxy) || trustProxy < 1) return UNKNOWN_ADDRESS;
  const parts = (req.headers.get('x-forwarded-for') ?? '').split(',').map((part) => part.trim());
  if (parts.length < trustProxy) return UNKNOWN_ADDRESS;
  return parts[parts.length - trustProxy] || UNKNOWN_ADDRESS;
}

export function isSecure(req: Request): boolean {
  return new URL(req.url).protocol === 'https:' || req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim() === 'https';
}

// The CSRF rule for state changing requests: when the browser sends an Origin, it must be this site.
export function sameOrigin(req: Request): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.get('origin');
  if (origin === null) return true;
  let host: string;
  try {
    host = new URL(origin).host;
  } catch {
    return false;
  }
  const forwarded = req.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const own = req.headers.get('host') ?? new URL(req.url).host;
  return host === own || host === new URL(req.url).host || (forwarded !== undefined && forwarded !== '' && host === forwarded);
}

// The address the caller used to reach the app, as scheme and host. A forwarding header is read only when TRUST_PROXY
// says a proxy writes it, and only when it has a plausible shape.
export function requestOrigin(req: Request, trustProxy: boolean | number | string): string {
  const url = new URL(req.url);
  if (trustProxy === false || trustProxy === '') return url.origin;
  const first = (name: string) => req.headers.get(name)?.split(',')[0]?.trim();
  const proto = first('x-forwarded-proto');
  const host = first('x-forwarded-host') || req.headers.get('host')?.trim();
  const scheme = proto === 'http' || proto === 'https' ? proto : url.protocol.slice(0, -1);
  const hostOk = host !== undefined && /^(?:[A-Za-z0-9.-]+|\[[0-9A-Fa-f:]+\])(?::\d{1,5})?$/.test(host);
  return `${scheme}://${hostOk ? host : url.host}`;
}
