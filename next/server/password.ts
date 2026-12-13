import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await deriveKey(password, salt, 64) as Buffer;
  return `scrypt:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function passwordVerifier(encoded?: string): (password: string) => Promise<boolean> {
  if (!encoded) return async () => false;
  const match = /^scrypt:([a-f0-9]{32}):([a-f0-9]{128})$/i.exec(encoded);
  if (!match) throw new Error('LOGIN_PASSWORD_HASH must use scrypt:salt:hash format');
  const salt = Buffer.from(match[1], 'hex'), expected = Buffer.from(match[2], 'hex');
  return async password => {
    if (!password || Buffer.byteLength(password) > 1024) return false;
    const actual = await deriveKey(password, salt, expected.length) as Buffer;
    return timingSafeEqual(actual, expected);
  };
}
