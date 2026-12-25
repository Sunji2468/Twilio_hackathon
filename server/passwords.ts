import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt) as (pw: string, salt: Buffer, len: number, opts: crypto.ScryptOptions) => Promise<Buffer>;
const OPTS: crypto.ScryptOptions = { N: 16384, r: 8, p: 1 };
const LEN = 64;

/** The password the seeded demonstration accounts start with. They are fictional accounts. */
export const DEMO_PASSWORD = '12345678';

/** `scrypt$<salt>$<hash>`, both base64. A random salt per password. */
export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, LEN, OPTS);
  return `scrypt$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const [kind, salt, hash] = (stored ?? '').split('$');
  if (kind !== 'scrypt' || !salt || !hash) { await scrypt(password, Buffer.alloc(16), LEN, OPTS); return false; } // same work whether or not the account exists
  const want = Buffer.from(hash, 'base64');
  const got = await scrypt(password, Buffer.from(salt, 'base64'), want.length, OPTS);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}

let demoHash: Promise<string> | null = null;
/** One hash shared by every seeded account, so seeding stays fast. */
export const demoPasswordHash = (): Promise<string> => (demoHash ??= hashPassword(DEMO_PASSWORD));
