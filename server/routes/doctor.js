import { Hono } from 'hono';
import { DOCTOR, clinicRoute, fail, notify, readBody } from '../http.js';
import { listColumns, listFrom } from '../appointments.js';
import { date, optional, optionalText, text, time, z } from '../fields.js';

const DAYS = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const medicine = z.object({ name: text('Medicine name', 120), dose: optionalText(80), frequency: optionalText(80) });
const record = z.object({
  diagnosis: optionalText(2000), notes: optionalText(10000), treatment: optionalText(5000),
  medicines: z.array(medicine).max(40).optional(), followUpDate: optional(date('Follow-up date')),
  version: z.number().int().min(0), complete: z.boolean().default(false),
});

export default new Hono()
  .get('/appointments', clinicRoute(DOCTOR, async ({ c, q, user }) => {
    const past = c.req.query('when') === 'past';
    return { appointments: await q(`select ${listColumns('$1')} from ${listFrom} where a.doctor_id = $2 and a.status <> 'cancelled'
      and a.date ${past ? '<' : '>='} (now() at time zone $1)::date
      order by a.date ${past ? 'desc' : 'asc'}, coalesce(a.consult_time, a.registered_time), a.created_at limit 200`, [user.timezone, user.doctor_id]) };
  }))
  .get('/appointments/:id', clinicRoute(DOCTOR, async ({ c, q, user, audit }) => {
    const [a] = await q(`select ${listColumns('$1')}, a.patient_id, a.age, a.height_cm, a.weight_kg, a.bp,
        k.diagnosis, k.notes, k.treatment, k.medicines, k.follow_up_date, coalesce(k.version, 0) as version, d.medicines_enabled, d.frequency_options
      from ${listFrom} where a.id = $2 and a.doctor_id = $3`, [user.timezone, c.req.param('id'), user.doctor_id]);
    if (!a) fail(404, 'Appointment not found.');
    // Earlier visits to any doctor in this clinic: the treating doctor needs the patient's history.
    const history = await q(`select a.date, d.name as doctor, a.reason, k.diagnosis, k.treatment, k.medicines
      from clinic.appointments a join clinic.doctors d on d.id = a.doctor_id join clinic.consultations k on k.appointment_id = a.id
      where a.patient_id = $1 and a.id <> $2 order by a.date desc limit 20`, [a.patient_id, a.id]);
    await audit('record_viewed', a.code);
    delete a.patient_id;
    return { ...a, history };
  }))
  .put('/appointments/:id/record', clinicRoute(DOCTOR, async ({ c, q, user, audit }) => {
    const b = await readBody(c, record);
    const [a] = await q(`select a.id, a.code, a.status, a.date > (now() at time zone $3)::date as future, coalesce(k.version, 0) as version, coalesce(k.medicines, '[]') as medicines, k.follow_up_date
      from clinic.appointments a left join clinic.consultations k on k.appointment_id = a.id where a.id=$1 and a.doctor_id=$2 for update of a`, [c.req.param('id'), user.doctor_id, user.timezone]);
    if (!a) fail(404, 'Appointment not found.');
    if (a.future) fail(409, 'This appointment has not happened yet.');
    if (['no_show', 'cancelled'].includes(a.status)) fail(409, 'This appointment was marked as not attended. Ask reception to reopen it.');
    if (a.version !== b.version) fail(409, 'This record was changed in another window. Reopen it to see the latest version before saving.');
    if (b.followUpDate && b.followUpDate <= a.date) fail(422, 'The follow-up date must be after the visit.');
    await q(`insert into clinic.consultations (appointment_id, clinic_id, doctor_id, diagnosis, notes, treatment, medicines, follow_up_date)
      values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (appointment_id) do update set diagnosis=excluded.diagnosis, notes=excluded.notes,
        treatment=excluded.treatment, medicines=excluded.medicines, follow_up_date=excluded.follow_up_date,
        follow_up_status = case when clinic.consultations.follow_up_date is distinct from excluded.follow_up_date then 'pending' else clinic.consultations.follow_up_status end,
        version = clinic.consultations.version + 1, updated_at = now()`,
      [a.id, user.clinic_id, user.doctor_id, b.diagnosis, b.notes, b.treatment, JSON.stringify(b.medicines ?? a.medicines), b.followUpDate]);
    if (b.complete && a.status !== 'completed') await q("update clinic.appointments set status='completed', started_at=coalesce(started_at, now()), completed_at=now() where id=$1", [a.id]);
    await audit(b.complete ? 'record_completed' : 'record_saved', a.code, { version: a.version + 1 });
    return { version: a.version + 1 };
  }))

  .get('/availability', clinicRoute(DOCTOR, async ({ q, user }) => ({
    shift: (await q('select clock_in, clock_out from clinic.attendance where doctor_id=$1 order by clock_in desc limit 1', [user.doctor_id]))[0] ?? null,
    hours: await q('select weekday, starts, ends from clinic.working_hours where doctor_id=$1 order by weekday', [user.doctor_id]),
    leave: await q('select type, starts, ends, reason, status from clinic.leave_requests where doctor_id=$1 order by created_at desc limit 50', [user.doctor_id]),
  })))
  .post('/clock', clinicRoute(DOCTOR, async ({ c, q, user, audit }) => {
    const { to } = await readBody(c, z.object({ to: z.enum(['in', 'out']) }));
    const rows = to === 'in'
      ? await q(`insert into clinic.attendance (clinic_id, doctor_id, clock_in) values ($1,$2,clock_timestamp())
          on conflict (doctor_id) where clock_out is null do nothing returning id`, [user.clinic_id, user.doctor_id])
      : await q('update clinic.attendance set clock_out = clock_timestamp() where doctor_id=$1 and clock_out is null returning id', [user.doctor_id]);
    if (!rows.length) fail(409, to === 'in' ? 'You are already clocked in.' : 'You are not clocked in.');
    await notify(q, user.clinic_id, `Doctor clocked ${to}`, `${user.name} clocked ${to}.`);
    await audit(`clocked_${to}`);
  }))
  .put('/hours', clinicRoute(DOCTOR, async ({ c, q, user, audit }) => {
    const { hours } = await readBody(c, z.object({ hours: z.array(z.object({ weekday: z.number().int().min(1).max(7), starts: time('Start time'), ends: time('End time') })).max(7) }));
    const wrong = hours.find(h => h.ends <= h.starts);
    if (wrong) fail(422, `${DAYS[wrong.weekday]}: the end time must be after the start time.`);
    if (new Set(hours.map(h => h.weekday)).size !== hours.length) fail(422, 'Each day can appear once.');
    await q('delete from clinic.working_hours where doctor_id=$1', [user.doctor_id]);
    for (const h of hours) await q('insert into clinic.working_hours (clinic_id, doctor_id, weekday, starts, ends) values ($1,$2,$3,$4,$5)', [user.clinic_id, user.doctor_id, h.weekday, h.starts, h.ends]);
    await notify(q, user.clinic_id, 'Working hours changed', `${user.name} updated their weekly hours.`);
    await audit('hours_updated');
  }))
  .post('/leave', clinicRoute(DOCTOR, async ({ c, q, user, audit }) => {
    const b = await readBody(c, z.object({ type: z.enum(['Leave', 'Holiday', 'Personal day', 'Training / conference']), starts: date('Start date'), ends: date('End date'), reason: optionalText(500) }));
    if (b.ends < b.starts) fail(422, 'The end date cannot be before the start date.', { ends: 'Choose a later date.' });
    await q('insert into clinic.leave_requests (clinic_id, doctor_id, type, starts, ends, reason) values ($1,$2,$3,$4,$5,$6)', [user.clinic_id, user.doctor_id, b.type, b.starts, b.ends, b.reason]);
    await notify(q, user.clinic_id, 'New leave request', `${user.name} asked for time off from ${b.starts} to ${b.ends}.`);
    await audit('leave_requested');
  }))

  .get('/settings', clinicRoute(DOCTOR, async ({ q, user }) => (await q('select medicines_enabled, frequency_options from clinic.doctors where id=$1', [user.doctor_id]))[0]))
  .put('/settings', clinicRoute(DOCTOR, async ({ c, q, user }) => {
    const b = await readBody(c, z.object({ medicinesEnabled: z.boolean(), frequencyOptions: z.array(text('Dosage frequency', 80)).max(30) }));
    if (b.medicinesEnabled && !b.frequencyOptions.length) fail(422, 'Add at least one dosage frequency.');
    await q('update clinic.doctors set medicines_enabled=$2, frequency_options = case when cardinality($3::text[]) > 0 then $3 else frequency_options end where id=$1',
      [user.doctor_id, b.medicinesEnabled, [...new Set(b.frequencyOptions)]]);
  }));
