import { Hono } from 'hono';
import { ADMIN, CLINIC, FRONT_DESK, clinicRoute, fail, notify, readBody } from '../http.js';
import { arrangeQueue, listColumns, listFrom, statusSql } from '../appointments.js';
import { date, money, number, optional, optionalText, phone, text, time, z } from '../fields.js';

const like = s => `%${s.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
const isDate = s => /^\d{4}-\d\d-\d\d$/.test(s ?? '') && !Number.isNaN(Date.parse(s));
const uuid = message => z.guid({ error: message });

const payment = {
  amount: money('Fee'), mode: z.enum(['UPI', 'Cash', 'Card', 'Pay later'], { error: 'Choose how the patient is paying.' }),
  status: z.enum(['pending', 'paid', 'verified']), upiReference: optional(z.string().trim().max(60)),
};
const checkPayment = p => { if (p.mode === 'Pay later' && p.status !== 'pending') fail(422, '"Pay later" can only be pending. Choose UPI, cash or card once it is paid.', { mode: 'Choose how it was paid.' }); };

const newAppointment = z.object({
  patientName: text('Patient name', 120), phone,
  age: optional(number('Age', 0, 120).int()), height: optional(number('Height', 1, 250)), weight: optional(number('Weight', 0.1, 500)),
  bp: optional(z.string().trim().regex(/^\d{2,3}\/\d{2,3}$/, 'Write blood pressure like 120/80.')),
  date: date('Appointment date'), consultTime: optional(time('Consultation time')), registeredTime: optional(time('Registration time')),
  duration: number('Duration', 1, 180).int().default(5), doctorId: uuid('Choose a doctor.'),
  reason: text('Reason for visit', 2000), ...payment,
});

export default new Hono()
  .get('/patients', clinicRoute(FRONT_DESK, async ({ c, q }) => {
    const term = (c.req.query('q') ?? '').trim().slice(0, 60);
    if (term.length < 3) return { patients: [] };
    const digits = term.replace(/\D/g, '');
    return { patients: await q(`
      select p.id, p.name, p.phone, last.date as last_visit, last.age, last.height_cm
      from clinic.patients p left join lateral (select date, age, height_cm from clinic.appointments a where a.patient_id = p.id order by date desc limit 1) last on true
      where lower(p.name) like $1 or ($2 <> '' and p.phone like '%' || $2 || '%') order by last.date desc nulls last limit 6`,
      [like(term), digits.length >= 4 ? digits : '']) };
  }))

  .get('/overview', clinicRoute(FRONT_DESK, async ({ q, user }) => {
    const tz = user.timezone;
    const doctors = await q(`select d.id, d.name, d.speciality,
        exists (select 1 from clinic.attendance t where t.doctor_id = d.id and t.clock_out is null) as on_duty,
        exists (select 1 from clinic.leave_requests l where l.doctor_id = d.id and l.status='approved' and (now() at time zone $1)::date between l.starts and l.ends) as on_leave
      from clinic.doctors d where d.active or exists (select 1 from clinic.appointments a where a.doctor_id = d.id and a.date = (now() at time zone $1)::date and a.status in ('booked','consulting'))
      order by d.name`, [tz]);
    const today = await q(`select ${listColumns('$1')} from ${listFrom} where a.date = (now() at time zone $1)::date`, [tz]);
    const [money] = await q(`select coalesce(sum(amount),0) as collected,
        (select count(*) from clinic.payments x where x.status = 'paid') as to_verify
      from clinic.payments where status='verified' and (verified_at at time zone $1)::date = (now() at time zone $1)::date`, [tz]);
    const count = (...s) => today.filter(a => s.includes(a.status)).length;
    return {
      counts: { total: today.length - count('cancelled'), waiting: count('waiting', 'scheduled'), consulting: count('consulting'), completed: count('completed'), noShow: count('no_show') },
      ...money,
      doctors: doctors.map(d => ({ ...d, queue: arrangeQueue(today.filter(a => a.doctor_id === d.id)) })),
    };
  }))

  .get('/appointments', clinicRoute(FRONT_DESK, async ({ c, q, user }) => {
    const { from, to, doctor, status, search, page } = c.req.query();
    const args = [user.timezone], where = [];
    const add = (sql, value) => { args.push(value); where.push(sql.replace('?', `$${args.length}`)); };
    if (isDate(from)) add('a.date >= ?', from);
    if (isDate(to)) add('a.date <= ?', to);
    if (/^[0-9a-f-]{36}$/.test(doctor ?? '')) add('a.doctor_id = ?', doctor);
    if (status) add(`${statusSql('$1')} = ?`, status);
    if (search?.trim()) { args.push(like(search.trim().slice(0, 60))); where.push(`(lower(p.name) like $${args.length} or p.phone like $${args.length} or lower(a.code) like $${args.length})`); }
    const offset = Math.min(200, Math.max(0, Number.parseInt(page, 10) || 0)) * 50;
    const rows = await q(`select ${listColumns('$1')} from ${listFrom} ${where.length ? `where ${where.join(' and ')}` : ''}
      order by a.date desc, a.created_at desc limit 51 offset ${offset}`, args);
    return { appointments: rows.slice(0, 50), more: rows.length > 50 };
  }))

  .post('/appointments', clinicRoute(FRONT_DESK, async ({ c, q, user, audit }) => {
    const b = await readBody(c, newAppointment);
    checkPayment(b);
    const [clock] = await q(`select (now() at time zone $1)::date as today, to_char(now() at time zone $1, 'HH24:MI') as time`, [user.timezone]);
    if (b.date < clock.today) fail(422, 'The appointment date is in the past.', { date: 'Choose today or a later date.' });
    if (b.date === clock.today && b.consultTime && b.consultTime < clock.time) fail(422, 'The consultation time has already passed.', { consultTime: 'Choose a later time.' });
    if (b.date === clock.today && b.registeredTime > clock.time) fail(422, 'The registration time is in the future.', { registeredTime: 'Choose an earlier time.' });
    const [doctor] = await q(`select d.id, d.active, exists (select 1 from clinic.leave_requests l where l.doctor_id = d.id and l.status='approved' and $2::date between l.starts and l.ends) as on_leave
      from clinic.doctors d where d.id = $1`, [b.doctorId, b.date]);
    if (!doctor?.active) fail(422, 'Choose a doctor who is active at this clinic.', { doctorId: 'Choose another doctor.' });
    if (doctor.on_leave) fail(422, 'This doctor is on approved leave that day.', { doctorId: 'Choose another doctor or date.' });

    const [patient] = await q(`insert into clinic.patients (clinic_id, name, phone) values ($1,$2,$3)
      on conflict (clinic_id, phone, lower(name)) do update set name = excluded.name returning id`, [user.clinic_id, b.patientName, b.phone]);
    const [{ value }] = await q(`insert into clinic.daily_counters (clinic_id, day, value) values ($1,$2,1)
      on conflict (clinic_id, day) do update set value = clinic.daily_counters.value + 1 returning value`, [user.clinic_id, clock.today]);
    const code = `CD-${clock.today.replaceAll('-', '')}-${String(value).padStart(3, '0')}`;
    const [{ id }] = await q(`insert into clinic.appointments (clinic_id, code, patient_id, doctor_id, date, consult_time, registered_time, duration_min, reason, age, height_cm, weight_kg, bp, created_by)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) returning id`,
      [user.clinic_id, code, patient.id, b.doctorId, b.date, b.consultTime, b.registeredTime ?? clock.time, b.duration, b.reason, b.age, b.height, b.weight, b.bp, user.id]);
    await q(`insert into clinic.payments (appointment_id, clinic_id, amount, mode, status, upi_reference, verified_at, verified_by)
      values ($1,$2,$3,$4,$5,$6, case when $5 = 'verified' then now() end, case when $5 = 'verified' then $7::uuid end)`,
      [id, user.clinic_id, b.amount, b.mode, b.status, b.mode === 'UPI' ? b.upiReference : null, user.id]);
    await audit('appointment_created', code);
    if (b.status === 'verified') await audit('payment_verified', code, { amount: b.amount, mode: b.mode });
    return { id, code };
  }))

  .get('/appointments/:id', clinicRoute(FRONT_DESK, async ({ c, q, user, audit }) => {
    const [a] = await q(`select ${listColumns('$1')}, a.age, a.height_cm, a.weight_kg, a.bp, d.phone as doctor_phone,
        v.display_name as verified_by, pay.verified_at, k.treatment, k.medicines, k.follow_up_date, k.updated_at as record_updated_at,
        case when $3 then k.diagnosis end as diagnosis, case when $3 then k.notes end as notes
      from ${listFrom} left join clinic.users v on v.id = pay.verified_by where a.id = $2`,
      [user.timezone, c.req.param('id'), user.reception_sees_clinical || user.role === 'clinic_admin']);
    if (!a) fail(404, 'Appointment not found.');
    if (a.has_record) await audit('record_viewed', a.code);
    return a;
  }))

  // Shared by reception and doctors. Row locks keep two desks from starting two patients for one doctor.
  .post('/appointments/:id/status', clinicRoute(CLINIC, async ({ c, q, user, audit }) => {
    const { action } = await readBody(c, z.object({ action: z.enum(['start', 'complete', 'no_show', 'cancel', 'reopen']) }));
    const id = c.req.param('id');
    const [target] = await q('select doctor_id, date from clinic.appointments where id = $1', [id]);
    if (!target || (user.role === 'doctor' && target.doctor_id !== user.doctor_id)) fail(404, 'Appointment not found.');
    await q('select 1 from clinic.doctors where id = $1 for update', [target.doctor_id]);
    const day = await q(`select ${listColumns('$1')} from ${listFrom} where a.doctor_id = $2 and a.date = $3`, [user.timezone, target.doctor_id, target.date]);
    const a = day.find(x => x.id === id);
    const allowed = {
      start: ['waiting', 'scheduled'], complete: ['consulting'], no_show: ['waiting', 'scheduled', 'unmarked'],
      cancel: ['waiting', 'scheduled', 'unmarked'], reopen: ['no_show', 'cancelled'],
    }[action];
    if (!allowed.includes(a.status)) fail(409, 'This appointment has already moved on. The list has been refreshed.');
    if (action === 'start') {
      const [{ today }] = await q('select (now() at time zone $1)::date as today', [user.timezone]);
      if (a.date !== today) fail(409, 'Only today\'s appointments can be started.');
      if (day.some(x => x.status === 'consulting')) fail(409, 'This doctor already has a patient in consultation.');
      if (!arrangeQueue(day).find(x => x.id === id).can_start) fail(409, 'Another patient is ahead in this doctor\'s queue.');
    }
    await q({
      start: "update clinic.appointments set status='consulting', started_at=now(), completed_at=null where id=$1",
      complete: "update clinic.appointments set status='completed', completed_at=now() where id=$1",
      no_show: "update clinic.appointments set status='no_show' where id=$1",
      cancel: "update clinic.appointments set status='cancelled' where id=$1",
      reopen: "update clinic.appointments set status='booked' where id=$1",
    }[action], [id]);
    await audit(`appointment_${action}`, a.code);
  }))

  .put('/appointments/:id/payment', clinicRoute(FRONT_DESK, async ({ c, q, user, audit }) => {
    const b = await readBody(c, z.object(payment));
    checkPayment(b);
    const [old] = await q('select pay.*, a.code from clinic.payments pay join clinic.appointments a on a.id = pay.appointment_id where pay.appointment_id = $1 for update of pay', [c.req.param('id')]);
    if (!old) fail(404, 'Appointment not found.');
    if (old.status === 'verified' && user.role !== 'clinic_admin') fail(403, 'This payment is verified. Only a clinic administrator can change it.');
    await q(`update clinic.payments set amount=$2, mode=$3, status=$4, upi_reference=$5, updated_at=now(),
        verified_at = case when $4 = 'verified' then coalesce(verified_at, now()) end,
        verified_by = case when $4 = 'verified' then coalesce(verified_by, $6::uuid) end where appointment_id=$1`,
      [c.req.param('id'), b.amount, b.mode, b.status, b.mode === 'UPI' ? b.upiReference : null, user.id]);
    await audit(b.status === 'verified' && old.status !== 'verified' ? 'payment_verified' : 'payment_updated', old.code,
      { from: { amount: old.amount, mode: old.mode, status: old.status }, to: { amount: b.amount, mode: b.mode, status: b.status } });
  }))

  .get('/follow-ups', clinicRoute(FRONT_DESK, async ({ q, user }) => ({
    ...(await q('select (now() at time zone $1)::date as today', [user.timezone]))[0],
    followUps: await q(`select a.id, p.name as patient, p.phone, d.name as doctor, a.date as last_visit, k.follow_up_date as due, k.follow_up_status as status
      from clinic.consultations k join clinic.appointments a on a.id = k.appointment_id
      join clinic.patients p on p.id = a.patient_id join clinic.doctors d on d.id = a.doctor_id
      where k.follow_up_date is not null order by (k.follow_up_status = 'completed'), k.follow_up_date limit 500`),
  })))
  .patch('/follow-ups/:id', clinicRoute(FRONT_DESK, async ({ c, q, audit }) => {
    const { status } = await readBody(c, z.object({ status: z.enum(['pending', 'contacted', 'booked', 'completed']) }));
    const rows = await q('update clinic.consultations set follow_up_status=$2 where appointment_id=$1 and follow_up_date is not null returning appointment_id', [c.req.param('id'), status]);
    if (!rows.length) fail(404, 'Follow-up not found.');
    await audit('follow_up_updated', c.req.param('id'), { status });
  }))

  .get('/notifications', clinicRoute(FRONT_DESK, async ({ q, user }) => {
    const [{ week, seen }] = await q(`select to_char(now() at time zone $1, 'IYYY-IW') as week,
      exists (select 1 from clinic.notifications where dedupe_key = 'follow-ups-' || to_char(now() at time zone $1, 'IYYY-IW')) as seen`, [user.timezone]);
    if (!seen) {
      const [due] = await q(`select count(*) as total, count(*) filter (where follow_up_date < (now() at time zone $1)::date) as overdue
        from clinic.consultations where follow_up_status <> 'completed' and follow_up_date <= (now() at time zone $1)::date + 7`, [user.timezone]);
      if (due.total) await notify(q, user.clinic_id, 'Follow-ups this week', `${due.total} patient${due.total === 1 ? '' : 's'} to follow up this week, ${due.overdue} overdue.`, `follow-ups-${week}`);
    }
    return { notifications: await q(`select id, title, message, read, remind_at, created_at from clinic.notifications
      where remind_at is null or remind_at <= now() order by coalesce(remind_at, created_at) desc limit 50`) };
  }))
  .post('/notifications/read-all', clinicRoute(FRONT_DESK, async ({ q }) => {
    await q('update clinic.notifications set read = true where not read and (remind_at is null or remind_at <= now())');
  }))
  .patch('/notifications/:id', clinicRoute(FRONT_DESK, async ({ c, q }) => {
    const b = await readBody(c, z.object({ read: z.boolean().optional(), remindInMinutes: z.number().int().min(1).max(43200).optional() }));
    if (b.remindInMinutes) await q('update clinic.notifications set read=false, remind_at = now() + make_interval(mins => $2) where id=$1', [c.req.param('id'), b.remindInMinutes]);
    else if (b.read !== undefined) await q('update clinic.notifications set read=$2 where id=$1', [c.req.param('id'), b.read]);
  }));
