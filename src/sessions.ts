import { createHmac, scryptSync, timingSafeEqual } from 'node:crypto';
import { isSecure } from './http';

export const OPERATOR_COOKIE = 'operator_session';
export const TENANT_COOKIE = 'tenant_session';
export const SESSION_MS = 12 * 60 * 60_000;

const OPERATOR_DOMAIN = 'multi-tenant-messaging-starter:operator-session:v1';
const TENANT_DOMAIN = 'multi-tenant-messaging-starter:tenant-session:v1';
const OPERATOR_BINDING_DOMAIN = 'multi-tenant-messaging-starter:operator-password:v1';
const TENANT_BINDING_DOMAIN = 'multi-tenant-messaging-starter:tenant-password:v1';

export interface TenantSessionClaims {
  tenantId: string;
  userId: string;
  // Derived from the user's stored password hash by `tenantBinding`. A reset or change of the password changes it.
  binding: string;
}

export interface SessionCodec {
  operatorCookie(req: Request, now: number): string;
  clearOperatorCookie(req: Request): string;
  readOperator(cookieHeader: string | null | undefined, now: number): boolean;
  tenantCookie(req: Request, claims: TenantSessionClaims, now: number): string;
  clearTenantCookie(req: Request): string;
  readTenant(cookieHeader: string | null | undefined, now: number): TenantSessionClaims | null;
  // A short keyed digest of a stored password hash, for the `binding` claim.
  tenantBinding(passwordHash: string): string;
  // True when the claims were issued for this stored password hash.
  tenantBindingMatches(claims: TenantSessionClaims, passwordHash: string): boolean;
}

const flags = (req: Request, maxAgeSeconds: number) => `HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}${isSecure(req) ? '; Secure' : ''}`;

function readCookie(header: string | null | undefined, name: string): string | undefined {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === name) return part.slice(at + 1).trim();
  }
  return undefined;
}

const validExpiry = (text: string | undefined, now: number): text is string => text !== undefined && /^\d{1,16}$/.test(text) && Number(text) > now;

// The operator cookie is bound to the configured operator password, so changing OPERATOR_PASSWORD ends operator sessions.
export function createSessionCodec(secret: string, operatorPassword: string): SessionCodec {
  const sign = (domain: string, payload: string) => createHmac('sha256', secret).update(`${domain}\n${payload}`).digest('base64url');
  const matches = (domain: string, payload: string, signature: string) => {
    const expected = Buffer.from(sign(domain, payload));
    const given = Buffer.from(signature);
    return expected.length === given.length && timingSafeEqual(expected, given);
  };
  const bind = (domain: string, value: string) => createHmac('sha256', secret).update(`${domain}\n${value}`).digest('base64url').slice(0, 16);
  const operatorBinding = scryptSync(operatorPassword, `${secret}\n${OPERATOR_BINDING_DOMAIN}`, 12).toString('base64url');
  const tenantBinding = (passwordHash: string) => bind(TENANT_BINDING_DOMAIN, passwordHash);
  const seconds = SESSION_MS / 1000;

  return {
    operatorCookie(req, now) {
      const expires = String(now + SESSION_MS);
      return `${OPERATOR_COOKIE}=${expires}.${sign(OPERATOR_DOMAIN, `${expires}.${operatorBinding}`)}; ${flags(req, seconds)}`;
    },
    clearOperatorCookie: (req) => `${OPERATOR_COOKIE}=; ${flags(req, 0)}`,
    readOperator(header, now) {
      const [expires, signature, extra] = (readCookie(header, OPERATOR_COOKIE) ?? '').split('.');
      return validExpiry(expires, now) && signature !== undefined && extra === undefined && matches(OPERATOR_DOMAIN, `${expires}.${operatorBinding}`, signature);
    },
    tenantCookie(req, claims, now) {
      if (claims.tenantId.includes('.') || claims.userId.includes('.')) throw new Error('Session ids cannot contain a dot.');
      if (claims.binding.includes('.')) throw new Error('The session binding cannot contain a dot.');
      const payload = `${claims.tenantId}.${claims.userId}.${now + SESSION_MS}.${claims.binding}`;
      return `${TENANT_COOKIE}=${payload}.${sign(TENANT_DOMAIN, payload)}; ${flags(req, seconds)}`;
    },
    clearTenantCookie: (req) => `${TENANT_COOKIE}=; ${flags(req, 0)}`,
    readTenant(header, now) {
      const parts = (readCookie(header, TENANT_COOKIE) ?? '').split('.');
      if (parts.length !== 5) return null;
      const [tenantId, userId, expires, binding, signature] = parts as [string, string, string, string, string];
      if (!tenantId || !userId || !binding || !validExpiry(expires, now)) return null;
      return matches(TENANT_DOMAIN, `${tenantId}.${userId}.${expires}.${binding}`, signature) ? { tenantId, userId, binding } : null;
    },
    tenantBinding,
    tenantBindingMatches(claims, passwordHash) {
      const expected = Buffer.from(tenantBinding(passwordHash));
      const given = Buffer.from(claims.binding);
      return expected.length === given.length && timingSafeEqual(expected, given);
    },
  };
}
