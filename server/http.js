import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { asClinic, asPlatform } from './db.js';
import { hashToken } from './security.js';

export class HttpError extends Error {
  constructor(status, message, fields) { super(message); this.status = status; this.fields = fields; }
}
export const fail = (status, message, fields) => { throw new HttpError(status, message, fields); };

const secure = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
const COOKIE = secure ? '__Host-clinicdesk' : 'clinicdesk';
const cookieOptions = { httpOnly: true, secure, sameSite: 'Strict', path: '/' };
export const IDLE_MINUTES = 60;
export const SESSION_HOURS = 12;

export const readToken = c => getCookie(c, COOKIE);
export const writeToken = (c, token) => setCookie(c, COOKIE, token, { ...cookieOptions, maxAge: SESSION_HOURS * 3600 });
export const clearToken = c => deleteCookie(c, COOKIE, cookieOptions);

// Vercel sets x-real-ip itself and discards any value the visitor sends.
export const clientIp = c => (process.env.VERCEL && c.req.header('x-real-ip')) || 'local';

export async function readBody(c, schema) {
  let raw;
  try { raw = await c.req.json(); } catch { fail(400, 'The request could not be read.'); }
  return check(schema, raw);
}
export function check(schema, raw) {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const fields = {};
  for (const issue of parsed.error.issues) fields[issue.path[0] ?? 'form'] ??= issue.message;
  fail(422, Object.values(fields)[0], fields);
}

export async function currentUser(c) {
  const token = readToken(c);
  if (!token) return null;
  // Screens refresh themselves in the background; that must not keep an unattended desk signed in.
  const background = c.req.header('x-background') === '1';
  return asPlatform(async q => {
    const [user] = await q(`
      select u.id, u.username, u.display_name as name, u.role, u.clinic_id, u.must_change_password, c.name as clinic_name,
             c.timezone, c.reception_sees_clinical, d.id as doctor_id, s.last_seen_at < now() - interval '1 minute' as stale
      from clinic.sessions s join clinic.users u on u.id = s.user_id
      left join clinic.clinics c on c.id = u.clinic_id
      left join clinic.doctors d on d.user_id = u.id
      where s.token_hash = $1 and s.expires_at > now() and s.last_seen_at > now() - make_interval(mins => $2)
        and u.active and (c.id is null or c.status = 'active')`, [hashToken(token), IDLE_MINUTES]);
    if (user?.stale && !background) await q('update clinic.sessions set last_seen_at = now() where token_hash = $1', [hashToken(token)]);
    return user ?? null;
  });
}

async function authorise(c, roles) {
  const user = await currentUser(c);
  if (!user) fail(401, 'Your session has ended. Sign in again.');
  if (user.must_change_password) fail(403, 'Choose a new password before continuing.');
  if (!roles.includes(user.role)) fail(403, 'Your account does not have access to this.');
  return user;
}

/** Route wrapper for clinic users: checks the role, then runs inside that clinic's isolated transaction. */
export const clinicRoute = (roles, handler) => async c => {
  const user = await authorise(c, roles);
  if (c.req.param('id') !== undefined && !/^[0-9a-f-]{36}$/i.test(c.req.param('id'))) fail(404, 'Not found.');
  const result = await asClinic(user.clinic_id, q => handler({ c, q, user, audit: auditor(q, c, user) }));
  return result instanceof Response ? result : c.json(result ?? { ok: true });
};
export const platformRoute = handler => async c => {
  const user = await authorise(c, ['superadmin']);
  if (c.req.param('id') !== undefined && !/^[0-9a-f-]{36}$/i.test(c.req.param('id'))) fail(404, 'Not found.');
  return c.json(await asPlatform(q => handler({ c, q, user, audit: auditor(q, c, user) })) ?? { ok: true });
};

/** Never put names, phone numbers or clinical text in `detail`: the log is read more widely than the records. */
export const auditor = (q, c, user) => (action, target = null, detail = {}, clinicId = user.clinic_id) =>
  q('insert into clinic.audit_log (clinic_id, user_id, username, action, target, detail, ip) values ($1,$2,$3,$4,$5,$6,$7)',
    [clinicId, user.id, user.username, action, target, detail, clientIp(c)]);

export const FRONT_DESK = ['receptionist', 'clinic_admin'];
export const ADMIN = ['clinic_admin'];
export const DOCTOR = ['doctor'];
export const CLINIC = ['receptionist', 'clinic_admin', 'doctor'];

export const notify = (q, clinicId, title, message, dedupeKey = null) =>
  q(`insert into clinic.notifications (clinic_id, title, message, dedupe_key) values ($1,$2,$3,$4)
     on conflict (clinic_id, dedupe_key) do nothing`, [clinicId, title, message, dedupeKey]);
