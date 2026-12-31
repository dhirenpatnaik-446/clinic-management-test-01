import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { arrangeQueue } from '../server/appointments.js';
import { normalisePhone } from '../server/fields.js';
import { asPlatform, booking, closePool, inDays, makeClinic, reset, signIn, today } from './helpers.js';

let a, desk, doctor, admin;
const ok = r => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body; };
before(async () => {
  await reset(); a = await makeClinic('gamma');
  desk = await signIn('gamma.receptionist'); doctor = await signIn('gamma.doctor'); admin = await signIn('gamma.clinicadmin');
});
after(closePool);
const freshDoctor = async () => { await asPlatform(q => q("update clinic.appointments set status='completed' where status in ('booked','consulting')")); };

test('phone numbers become WhatsApp-ready international numbers', () => {
  assert.equal(normalisePhone('90000 12345'), '+919000012345');
  assert.equal(normalisePhone('09000012345'), '+919000012345');
  assert.equal(normalisePhone('+44 7700 900123'), '+447700900123');
  assert.equal(normalisePhone('12345'), null);
});

test('queue order, waiting time and early admission', () => {
  const at = (id, status, registered_time, extra = {}) => ({ id, status, registered_time, consult_time: null, duration_min: 10, created_at: 0, ...extra });
  const q = arrangeQueue([at('late', 'waiting', '10:30'), at('timed', 'scheduled', '08:00', { consult_time: '11:00' }), at('first', 'waiting', '09:00'), at('now', 'consulting', '09:30', { started_at: 0 })], 4 * 60000);
  assert.deepEqual(q.map(x => x.id), ['now', 'first', 'late', 'timed']);
  assert.deepEqual(q.map(x => x.wait_min), [undefined, 6, 16, 26]);
  assert.ok(q.every(x => !x.can_start));
  assert.equal(arrangeQueue([at('timed', 'scheduled', '08:00', { consult_time: '11:00' })])[0].can_start, true);
});

test('a visit from the front desk to the finished record', async () => {
  const { id, code } = ok(await desk.post('/appointments', booking(a.doctorId, { patientName: 'Asha Rao', age: 34, bp: '120/80' })));
  assert.match(code, /^CD-\d{8}-\d{3}$/);
  ok(await desk.post(`/appointments/${id}/status`, { action: 'start' }));
  assert.equal(ok(await desk.get('/overview')).doctors[0].queue[0].status, 'consulting');
  const record = { diagnosis: 'Secret diagnosis', notes: 'n', treatment: 'Rest', medicines: [{ name: 'Paracetamol', dose: '1', frequency: 'Twice daily' }], followUpDate: inDays(3), version: 0 };
  ok(await doctor.put(`/doctor/appointments/${id}/record`, record));
  assert.equal((await doctor.put(`/doctor/appointments/${id}/record`, record)).status, 409, 'a stale window must not overwrite');
  ok(await doctor.put(`/doctor/appointments/${id}/record`, { ...record, diagnosis: 'Changed', version: 1, complete: true }));
  const history = await asPlatform(q => q('select record from clinic.consultation_history where appointment_id = $1', [id]));
  assert.equal(history[0].record.diagnosis, 'Secret diagnosis');
  const seen = ok(await desk.get(`/appointments/${id}`));
  assert.equal(seen.diagnosis, null); assert.equal(seen.medicines[0].name, 'Paracetamol');
  assert.equal(ok(await admin.get(`/appointments/${id}`)).diagnosis, 'Changed');
  assert.equal(ok(await desk.get('/follow-ups')).followUps[0].due, inDays(3));
  ok(await desk.patch(`/follow-ups/${id}`, { status: 'contacted' }));
  assert.equal(ok(await desk.get('/notifications')).notifications.filter(n => n.title === 'Follow-ups this week').length, 1);

  const again = ok(await desk.post('/appointments', booking(a.doctorId, { patientName: 'asha rao' })));
  assert.equal(ok(await doctor.get(`/doctor/appointments/${again.id}`)).history[0].diagnosis, 'Changed');
  assert.equal(ok(await desk.get('/patients?q=asha')).patients.length, 1);
});

test('two desks starting patients at the same moment: only one succeeds', async () => {
  await freshDoctor();
  const ids = [];
  for (const n of ['One', 'Two', 'Three']) ids.push(ok(await desk.post('/appointments', booking(a.doctorId, { patientName: n }))).id);
  const results = await Promise.all(ids.map(id => desk.post(`/appointments/${id}/status`, { action: 'start' })));
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409, 409]);
});

test('simultaneous registrations get different numbers', async () => {
  const made = await Promise.all(Array.from({ length: 12 }, (_, i) => desk.post('/appointments', booking(a.doctorId, { patientName: `P${i}` }))));
  assert.equal(new Set(made.map(r => ok(r).code)).size, 12);
});

test('bad bookings are explained, not saved', async () => {
  for (const [extra, field] of [[{ phone: '123' }, 'phone'], [{ date: '2020-01-01' }, 'date'], [{ date: '2027-02-30' }, 'date'], [{ bp: 'high' }, 'bp'], [{ age: 200 }, 'age'], [{ reason: ' ' }, 'reason'], [{ mode: 'Pay later', status: 'verified' }, 'mode'], [{ amount: -5 }, 'amount']]) {
    const r = await desk.post('/appointments', booking(a.doctorId, extra));
    assert.equal(r.status, 422, JSON.stringify(extra)); assert.ok(r.body.fields[field], `${field}: ${JSON.stringify(r.body)}`);
  }
});

test('payments: verified once, one use per UPI reference, locked afterwards', async () => {
  const one = ok(await desk.post('/appointments', booking(a.doctorId))), two = ok(await desk.post('/appointments', booking(a.doctorId)));
  const upi = { amount: 500, mode: 'UPI', status: 'verified', upiReference: 'ABC123' };
  ok(await desk.put(`/appointments/${one.id}/payment`, upi));
  assert.equal((await desk.put(`/appointments/${two.id}/payment`, { ...upi, upiReference: 'abc123' })).status, 409);
  assert.equal((await desk.put(`/appointments/${one.id}/payment`, { ...upi, amount: 1 })).status, 403);
  const fees = ok(await admin.get(`/fees?from=${today()}&to=${today()}`));
  assert.equal(fees.total, 500); assert.equal(fees.groups[0].upi, 500);
  assert.equal(ok(await desk.get('/overview')).collected, 500);
});

test('Excel export is a valid workbook and keeps formulas as text', async () => {
  const { id } = ok(await desk.post('/appointments', booking(a.doctorId, { patientName: '=HYPERLINK("http://x")', status: 'verified' })));
  assert.ok(id);
  const file = unzipSync((await admin.get('/fees/export')).body);
  const sheet = strFromU8(file['xl/worksheets/sheet3.xml']);
  assert.ok(sheet.includes('=HYPERLINK(&quot;')); assert.ok(!sheet.includes('<f>'));
});

test('leave blocks bookings; clocking in and hours work', async () => {
  ok(await doctor.post('/doctor/leave', { type: 'Leave', starts: inDays(5), ends: inDays(6) }));
  const { leave } = ok(await desk.get('/attendance'));
  assert.equal((await desk.post(`/leave/${leave[0].id}/decision`, { status: 'approved' })).status, 403);
  ok(await admin.post(`/leave/${leave[0].id}/decision`, { status: 'approved' }));
  assert.equal((await desk.post('/appointments', booking(a.doctorId, { date: inDays(5) }))).status, 422);
  ok(await desk.post('/appointments', booking(a.doctorId, { date: inDays(7) })));
  ok(await doctor.post('/doctor/clock', { to: 'in' }));
  assert.equal((await doctor.post('/doctor/clock', { to: 'in' })).status, 409);
  ok(await doctor.post('/doctor/clock', { to: 'out' }));
  assert.equal((await admin.post(`/attendance/${a.doctorId}/correct`, { clockIn: '00:00' })).status, 409);
  ok(await doctor.put('/doctor/hours', { hours: [{ weekday: 1, starts: '09:00', ends: '17:00' }] }));
  assert.equal((await doctor.put('/doctor/hours', { hours: [{ weekday: 1, starts: '09:00', ends: '08:00' }] })).status, 422);
  assert.equal(ok(await doctor.get('/doctor/availability')).hours.length, 1);
});

test('an attendance correction can be entered when nothing was recorded', async () => {
  await asPlatform(q => q('delete from clinic.attendance'));
  ok(await admin.post(`/attendance/${a.doctorId}/correct`, { clockIn: '00:00' }));
  assert.equal(ok(await desk.get('/attendance')).doctors[0].on_duty, true);
});

test('settings, staff and doctors', async () => {
  const added = ok(await admin.post('/doctors', { name: 'Dr. New', speciality: 'ENT', fee: 700, phone: '', username: 'gamma.new' }));
  assert.match(added.password, /^\w{4}-\w{4}-\w{4}$/);
  assert.equal((await admin.post('/doctors', { name: 'Dr. New', speciality: 'ENT', fee: 700, username: 'gamma.new' })).status, 409);
  const list = ok(await desk.get('/doctors')).doctors, d = list.find(x => x.username === 'gamma.new');
  ok(await admin.put(`/doctors/${d.id}`, { name: 'Dr. New', speciality: 'ENT', fee: 750, phone: '', active: false }));
  assert.equal((await desk.post('/appointments', booking(d.id))).status, 422);
  ok(await admin.put('/clinic', { name: 'Gamma', address: '', phone: '', email: '', reception_sees_clinical: true }));
  ok(await doctor.put('/doctor/settings', { medicinesEnabled: true, frequencyOptions: ['Daily'] }));
  assert.deepEqual(ok(await doctor.get('/doctor/settings')).frequency_options, ['Daily']);
  assert.ok(ok(await admin.get('/audit')).entries.length > 5);
});
