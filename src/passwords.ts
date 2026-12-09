import { randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';

const N = 16384;
const R = 8;
const P = 1;
const KEY_BYTES = 32;
const SALT_BYTES = 16;
// No lookalike characters (0 O 1 l I), so a password can be read out or typed from a screen.
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
const MAX_COST = 2 ** 17;

const derive = (password: string, salt: Buffer, n: number, r: number, p: number, length: number) =>
  new Promise<Buffer>((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, length, { N: n, r, p, maxmem: 256 * n * r + 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_BYTES);
  const key = await derive(password, salt, N, R, P, KEY_BYTES);
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [scheme, n, r, p, salt, hash, extra] = stored.split('$');
    if (scheme !== 'scrypt' || !salt || !hash || extra !== undefined) return false;
    const cost = [n, r, p].map((part) => (/^\d+$/.test(part ?? '') ? Number(part) : 0)) as [number, number, number];
    const [nn, rr, pp] = cost;
    if (nn < 2 || nn > MAX_COST || (nn & (nn - 1)) !== 0 || rr < 1 || rr > 32 || pp < 1 || pp > 16) return false;
    const expected = Buffer.from(hash, 'base64url');
    const saltBytes = Buffer.from(salt, 'base64url');
    // A shorter key would match as a prefix of the real one, so the length is fixed.
    if (expected.length !== KEY_BYTES || saltBytes.length !== SALT_BYTES) return false;
    const actual = await derive(password, saltBytes, nn, rr, pp, expected.length);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;

// Verifies against a fixed dummy hash so an unknown email costs the same time as a wrong password.
export async function verifyAgainstDummy(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  await verifyPassword(password, await dummyHash);
}

export function generatePassword(): string {
  return Array.from({ length: 16 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
}

export const PASSWORD_ALPHABET = ALPHABET;
