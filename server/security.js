import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const COST = { N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 };   // OWASP-recommended scrypt setting

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await derive(password.normalize('NFKC'), salt, 32, COST);
  return `scrypt$${COST.N}$${COST.r}$${COST.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}
export async function verifyPassword(password, stored) {
  const [, N, r, p, salt, key] = stored.split('$');
  const expected = Buffer.from(key, 'base64');
  const actual = await derive(password.normalize('NFKC'), Buffer.from(salt, 'base64'), expected.length,
    { N: +N, r: +r, p: +p, maxmem: COST.maxmem });
  return timingSafeEqual(actual, expected);
}
// Checked when the username does not exist, so response time does not reveal which usernames are real.
export const DUMMY_HASH = await hashPassword(randomBytes(16).toString('hex'));

const COMMON = ['password', 'clinic', '12345678', 'qwerty', 'welcome', 'admin123', 'superpass'];
export function passwordProblem(password, username) {
  if (password.length < 10) return 'Use at least 10 characters.';
  const lower = password.toLowerCase();
  if (lower.includes(username.toLowerCase())) return 'Do not include your username in the password.';
  if (COMMON.some(word => lower.replace(/[^a-z0-9]/g, '').replace(word, '').length < 5)) return 'That password is too easy to guess.';
  if (new Set(password).size < 5) return 'That password is too easy to guess.';
  return null;
}
const LETTERS = 'abcdefghjkmnpqrstuvwxyz23456789';   // no look-alikes: easy to read out over a counter
export const temporaryPassword = () =>
  Array.from({ length: 3 }, () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join('')).join('-');

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = token => createHash('sha256').update(token).digest();
