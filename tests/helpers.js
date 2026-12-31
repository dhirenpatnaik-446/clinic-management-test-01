import pg from 'pg';
import { migrate } from '../scripts/migrate.js';

const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to an empty throwaway database.');
if (!/test/.test(new URL(url).pathname)) throw new Error('The test database name must contain "test": its contents are erased.');
process.env.DATABASE_URL = url;

export const { default: app } = await import('../server/app.js');
export const { asClinic, asPlatform, closePool } = await import('../server/db.js');
const { hashPassword } = await import('../server/security.js');

export async function reset() {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  await client.query('drop schema if exists clinic cascade; drop schema if exists clinic_meta cascade');
  await client.end();
  await migrate(url);
}
export const PASSWORD = 'Marigold-Lane-42';
const hash = await hashPassword(PASSWORD);

export async function makeClinic(prefix) {
  return asPlatform(async q => {
    const [{ id }] = await q('insert into clinic.clinics (name) values ($1) returning id', [`${prefix} clinic`]);
    const users = {};
    for (const role of ['clinic_admin', 'receptionist', 'doctor']) {
      users[role] = (await q('insert into clinic.users (clinic_id, username, password_hash, display_name, role, must_change_password) values ($1,$2,$3,$4,$5,false) returning id', [id, `${prefix}.${role.replace('_', '')}`, hash, `${prefix} ${role}`, role]))[0].id;
    }
    const [{ id: doctorId }] = await q("insert into clinic.doctors (clinic_id, user_id, name, speciality, fee) values ($1,$2,$3,'General',500) returning id", [id, users.doctor, `Dr. ${prefix}`]);
    return { id, users, doctorId };
  });
}
export const makeSuper = () => asPlatform(q => q("insert into clinic.users (username, password_hash, display_name, role, must_change_password) values ('root.super',$1,'Root','superadmin',false)", [hash]));

/** A small browser: keeps its cookie and sends the headers a real one would. */
export function client() {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const res = await app.request(`http://clinic.test/api${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { host: 'clinic.test', origin: 'http://clinic.test', 'content-type': 'application/json', cookie, ...headers },
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const type = res.headers.get('content-type') ?? '';
    return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : new Uint8Array(await res.arrayBuffer()) };
  };
  return {
    get: (p, h) => call('GET', p, undefined, h), post: (p, b = {}, h) => call('POST', p, b, h), put: (p, b, h) => call('PUT', p, b, h), patch: (p, b, h) => call('PATCH', p, b, h),
    get cookie() { return cookie; }, set cookie(v) { cookie = v; },
  };
}
export async function signIn(username, password = PASSWORD) {
  const c = client();
  const r = await c.post('/auth/login', { username, password });
  if (r.status !== 200) throw new Error(`sign-in failed for ${username}: ${JSON.stringify(r.body)}`);
  return c;
}
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const inDays = n => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
export const booking = (doctorId, extra = {}) => ({
  patientName: 'Test Patient', phone: '9000012345', date: today(), doctorId, reason: 'Fever', duration: 10,
  amount: 500, mode: 'Cash', status: 'pending', ...extra,
});
