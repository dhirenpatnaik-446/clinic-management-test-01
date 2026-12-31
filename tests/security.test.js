import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { PASSWORD, app, asClinic, asPlatform, booking, client, closePool, makeClinic, makeSuper, reset, signIn } from './helpers.js';

let a, b;
before(async () => { await reset(); a = await makeClinic('alpha'); b = await makeClinic('beta'); await makeSuper(); });
after(closePool);

test('every data route refuses a visitor who is not signed in', async () => {
  const open = new Set(['/api/health', '/api/auth/login', '/api/auth/logout']);
  const routes = app.routes.filter(r => r.method !== 'ALL' && !open.has(r.path));
  assert.ok(routes.length > 40);
  for (const r of routes) {
    const res = await client()[r.method.toLowerCase()](r.path.replace('/api', '').replace(':id', a.doctorId), r.method === 'GET' ? undefined : {});
    assert.equal(res.status, 401, `${r.method} ${r.path}`);
  }
});

test('the prototype passwords no longer work', async () => {
  for (const [username, password] of [['admin', 'pass'], ['superadmin', 'superpass'], ['dra', 'dra123']]) {
    assert.equal((await client().post('/auth/login', { username, password })).status, 401);
  }
});

test('session cookie is unreadable by scripts and only its hash is stored', async () => {
  const c = client();
  const r = await c.post('/auth/login', { username: 'alpha.receptionist', password: PASSWORD });
  assert.match(r.headers.get('set-cookie'), /HttpOnly/);
  assert.match(r.headers.get('set-cookie'), /SameSite=Strict/);
  assert.ok(!JSON.stringify(r.body).includes('hash'));
  const token = c.cookie.split('=')[1];
  const rows = await asPlatform(q => q('select token_hash from clinic.sessions'));
  assert.ok(rows.every(x => !x.token_hash.toString('utf8').includes(token)));
});

test('signing out ends the session on the server', async () => {
  const c = await signIn('alpha.receptionist');
  const stolen = c.cookie;
  await c.post('/auth/logout');
  c.cookie = stolen;
  assert.equal((await c.get('/overview')).status, 401);
});

test('an idle session expires, and background refresh does not keep it alive', async () => {
  const c = await signIn('alpha.receptionist');
  await asPlatform(q => q("update clinic.sessions set last_seen_at = now() - interval '59 minutes'"));
  assert.equal((await c.get('/overview', { 'x-background': '1' })).status, 200);
  const [{ age }] = await asPlatform(q => q('select extract(epoch from now() - max(last_seen_at)) as age from clinic.sessions'));
  assert.ok(age > 3000);
  await asPlatform(q => q("update clinic.sessions set last_seen_at = now() - interval '61 minutes'"));
  assert.equal((await c.get('/overview')).status, 401);
});

test('repeated wrong passwords are blocked, even when sent at once', async () => {
  const tries = await Promise.all(Array.from({ length: 15 }, () => client().post('/auth/login', { username: 'beta.clinicadmin', password: 'wrong' })));
  assert.ok(tries.filter(r => r.status === 401).length <= 6);
  assert.equal((await client().post('/auth/login', { username: 'beta.clinicadmin', password: PASSWORD })).status, 429);
  await asPlatform(q => q('delete from clinic.login_attempts'));
});

test('requests from another website are refused', async () => {
  const c = await signIn('alpha.receptionist');
  assert.equal((await c.post('/appointments', booking(a.doctorId), { origin: 'https://evil.example' })).status, 403);
  assert.equal((await c.post('/appointments', booking(a.doctorId), { origin: '' })).status, 403);
  assert.equal((await c.post('/auth/logout', {}, { 'content-type': 'text/plain' })).status, 415);
});

test('each role reaches only its own screens', async () => {
  const desk = await signIn('alpha.receptionist'), doctor = await signIn('alpha.doctor'), root = await signIn('root.super'), admin = await signIn('alpha.clinicadmin');
  for (const p of ['/fees', '/fees/export', '/staff', '/audit', '/platform/clinics', '/doctor/appointments']) assert.equal((await desk.get(p)).status, 403, p);
  for (const p of ['/overview', '/appointments', '/patients?q=test', '/fees', '/platform/clinics']) assert.equal((await doctor.get(p)).status, 403, p);
  for (const p of ['/overview', '/appointments', '/fees', '/staff', '/doctor/appointments']) assert.equal((await root.get(p)).status, 403, p);
  assert.equal((await admin.get('/platform/clinics')).status, 403);
});

test('one clinic cannot see or change another clinic\'s records', async () => {
  const alpha = await signIn('alpha.receptionist'), beta = await signIn('beta.receptionist'), betaDoctor = await signIn('beta.doctor');
  const made = await alpha.post('/appointments', booking(a.doctorId, { patientName: 'Alpha Only' }));
  assert.equal(made.status, 200);
  const id = made.body.id;
  assert.equal((await beta.get(`/appointments/${id}`)).status, 404);
  assert.equal((await beta.post(`/appointments/${id}/status`, { action: 'cancel' })).status, 404);
  assert.equal((await beta.put(`/appointments/${id}/payment`, { amount: 0, mode: 'Cash', status: 'pending' })).status, 404);
  assert.equal((await betaDoctor.get(`/doctor/appointments/${id}`)).status, 404);
  assert.deepEqual((await beta.get('/patients?q=Alpha')).body.patients, []);
  assert.equal((await beta.get('/appointments')).body.appointments.length, 0);
  assert.equal((await beta.post('/appointments', booking(a.doctorId))).status, 422);
});

test('the database itself blocks cross-clinic access, whatever the query says', async () => {
  assert.equal((await asClinic(b.id, q => q('select * from clinic.patients'))).length, 0);
  assert.equal((await asClinic(b.id, q => q("update clinic.appointments set reason = 'x' returning id"))).length, 0);
  await assert.rejects(asClinic(b.id, q => q("insert into clinic.patients (clinic_id, name, phone) values ($1,'X','+919000000000')", [a.id])), /row-level security/);
  await assert.rejects(asClinic(a.id, q => q('select password_hash from clinic.users')), /permission denied/);
  await assert.rejects(asClinic(a.id, q => q("update clinic.users set role = 'clinic_admin'")), /permission denied/);
  await assert.rejects(asClinic(a.id, q => q('select * from clinic.login_attempts')), /permission denied/);
  await assert.rejects(asClinic(a.id, q => q('delete from clinic.appointments')), /permission denied/);
});

test('the audit log cannot be edited or erased, even by the database owner', async () => {
  await assert.rejects(asPlatform(q => q('delete from clinic.audit_log')), /append-only/);
  await assert.rejects(asPlatform(q => q("update clinic.audit_log set username = 'x'")), /append-only/);
});

test('a temporary password must be changed before anything else works', async () => {
  const admin = await signIn('alpha.clinicadmin');
  const made = await admin.post('/staff', { name: 'New Desk', username: 'alpha.newdesk', role: 'receptionist' });
  assert.equal(made.status, 200);
  const c = await signIn('alpha.newdesk', made.body.password);
  assert.equal((await c.get('/overview')).status, 403);
  assert.equal((await c.post('/auth/password', { current: made.body.password, next: 'short' })).status, 422);
  assert.equal((await c.post('/auth/password', { current: made.body.password, next: 'Password123' })).status, 422);
  assert.equal((await c.post('/auth/password', { current: 'nope', next: PASSWORD })).status, 422);
  assert.equal((await c.post('/auth/password', { current: made.body.password, next: PASSWORD })).status, 200);
  assert.equal((await c.get('/overview')).status, 200);
});

test('deactivating an account or suspending a clinic signs people out at once', async () => {
  const admin = await signIn('alpha.clinicadmin'), desk = await signIn('alpha.receptionist');
  await admin.patch(`/staff/${a.users.receptionist}`, { active: false });
  assert.equal((await desk.get('/overview')).status, 401);
  assert.equal((await client().post('/auth/login', { username: 'alpha.receptionist', password: PASSWORD })).status, 401);
  assert.equal((await admin.patch(`/staff/${a.users.clinic_admin}`, { active: false })).status, 409);
  const root = await signIn('root.super'), beta = await signIn('beta.receptionist');
  await root.patch(`/platform/clinics/${b.id}`, { status: 'suspended' });
  assert.equal((await beta.get('/overview')).status, 401);
  assert.equal((await client().post('/auth/login', { username: 'beta.receptionist', password: PASSWORD })).status, 403);
});

test('errors never leak internals', async () => {
  const c = await signIn('alpha.clinicadmin');
  const bad = await c.get("/appointments?search=%27%3B%20drop%20table%20x%3B--&from=2026-99-99&page=-4");
  assert.equal(bad.status, 200);
  assert.equal((await c.get('/appointments/not-a-uuid')).status, 404);
  assert.equal((await c.post('/appointments', 'x')).status, 422);
});
