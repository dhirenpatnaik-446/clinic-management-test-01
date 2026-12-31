import { Hono } from 'hono';
import { ADMIN, CLINIC, FRONT_DESK, clinicRoute, fail, notify, readBody } from '../http.js';
import { hashPassword, temporaryPassword } from '../security.js';
import { money, optional, optionalPhone, optionalText, text, time, username, z } from '../fields.js';

const doctorBody = z.object({ name: text('Doctor name', 120, 2), speciality: text('Speciality', 120, 2), fee: money('Consultation fee').default(0), phone: optionalPhone });
const endSessions = (q, userId) => q('delete from clinic.sessions where user_id = $1', [userId]);

export default new Hono()
  .get('/clinic', clinicRoute(CLINIC, async ({ q }) =>
    (await q('select name, address, phone, email, reception_sees_clinical from clinic.clinics'))[0]))
  .put('/clinic', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    const b = await readBody(c, z.object({
      name: text('Clinic name', 120, 2), address: optionalText(300), phone: optionalPhone,
      email: z.union([z.literal(''), z.email('Enter a valid email address.')]).default(''), reception_sees_clinical: z.boolean(),
    }));
    await q('update clinic.clinics set name=$2, address=$3, phone=$4, email=$5, reception_sees_clinical=$6 where id=$1',
      [user.clinic_id, b.name, b.address, b.phone, b.email, b.reception_sees_clinical]);
    await audit('clinic_updated', null, { reception_sees_clinical: b.reception_sees_clinical });
  }))

  .get('/doctors', clinicRoute(FRONT_DESK, async ({ c, q, user }) => {
    const day = c.req.query('date');
    return { doctors: await q(`
      select d.id, d.name, d.speciality, d.fee, d.phone, d.active, u.username,
        exists (select 1 from clinic.leave_requests l where l.doctor_id = d.id and l.status = 'approved'
          and coalesce($1::date, (now() at time zone $2)::date) between l.starts and l.ends) as on_leave
      from clinic.doctors d left join clinic.users u on u.id = d.user_id order by d.active desc, d.name`,
      [/^\d{4}-\d\d-\d\d$/.test(day ?? '') ? day : null, user.timezone]) };
  }))
  .post('/doctors', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    const b = await readBody(c, doctorBody.extend({ username }));
    const password = temporaryPassword();
    const [login] = await q(`insert into clinic.users (clinic_id, username, password_hash, display_name, role)
      values ($1,$2,$3,$4,'doctor') returning id`, [user.clinic_id, b.username, await hashPassword(password), b.name]);
    await q('insert into clinic.doctors (clinic_id, user_id, name, speciality, fee, phone) values ($1,$2,$3,$4,$5,$6)',
      [user.clinic_id, login.id, b.name, b.speciality, b.fee, b.phone]);
    await audit('staff_created', b.username, { role: 'doctor' });
    return { username: b.username, password };
  }))
  .put('/doctors/:id', clinicRoute(ADMIN, async ({ c, q, audit }) => {
    const b = await readBody(c, doctorBody.extend({ active: z.boolean() }));
    const [doctor] = await q('update clinic.doctors set name=$2, speciality=$3, fee=$4, phone=$5, active=$6 where id=$1 returning user_id, name',
      [c.req.param('id'), b.name, b.speciality, b.fee, b.phone, b.active]);
    if (!doctor) fail(404, 'Doctor not found.');
    await q('update clinic.users set display_name=$2, active=$3 where id=$1', [doctor.user_id, b.name, b.active]);
    if (!b.active) await endSessions(q, doctor.user_id);
    await audit('staff_updated', doctor.name, { active: b.active });
  }))

  .get('/staff', clinicRoute(ADMIN, async ({ q }) => ({
    staff: await q('select id, username, display_name as name, role, active, must_change_password, last_login_at from clinic.users order by active desc, role, display_name'),
  })))
  .post('/staff', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    const b = await readBody(c, z.object({ name: text('Name', 120), username, role: z.enum(['receptionist', 'clinic_admin']) }));
    const password = temporaryPassword();
    await q('insert into clinic.users (clinic_id, username, password_hash, display_name, role) values ($1,$2,$3,$4,$5)',
      [user.clinic_id, b.username, await hashPassword(password), b.name, b.role]);
    await audit('staff_created', b.username, { role: b.role });
    return { username: b.username, password };
  }))
  .patch('/staff/:id', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    const { active } = await readBody(c, z.object({ active: z.boolean() }));
    if (c.req.param('id') === user.id) fail(409, 'You cannot deactivate your own account.');
    const [target] = await q('update clinic.users set active=$2 where id=$1 returning id, username, role', [c.req.param('id'), active]);
    if (!target) fail(404, 'Account not found.');
    if (target.role === 'doctor') await q('update clinic.doctors set active=$2 where user_id=$1', [target.id, active]);
    if (!active) await endSessions(q, target.id);
    await audit('staff_updated', target.username, { active });
  }))
  .post('/staff/:id/reset-password', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    if (c.req.param('id') === user.id) fail(409, 'Use "Change password" for your own account.');
    const password = temporaryPassword();
    const [target] = await q('update clinic.users set password_hash=$2, must_change_password=true where id=$1 returning id, username',
      [c.req.param('id'), await hashPassword(password)]);
    if (!target) fail(404, 'Account not found.');
    await endSessions(q, target.id);
    await audit('password_reset', target.username);
    return { username: target.username, password };
  }))

  .get('/attendance', clinicRoute(FRONT_DESK, async ({ q, user }) => ({
    doctors: await q(`
      with today as (select (now() at time zone $1)::date as d)
      select d.id, d.name, last.clock_in, last.clock_out, (last.clock_in is not null and last.clock_out is null) as on_duty,
        coalesce((select floor(sum(extract(epoch from coalesce(a.clock_out, now()) - greatest(a.clock_in, (today.d::timestamp at time zone $1)))) / 60)::int
          from clinic.attendance a where a.doctor_id = d.id and coalesce(a.clock_out, now()) > (today.d::timestamp at time zone $1)), 0) as worked_minutes,
        coalesce((select json_agg(json_build_object('weekday', w.weekday, 'starts', to_char(w.starts,'HH24:MI'), 'ends', to_char(w.ends,'HH24:MI')) order by w.weekday)
          from clinic.working_hours w where w.doctor_id = d.id), '[]') as hours
      from clinic.doctors d cross join today
      left join lateral (select * from clinic.attendance a where a.doctor_id = d.id order by clock_in desc limit 1) last on true
      where d.active order by d.name`, [user.timezone]),
    leave: await q(`select l.id, d.name as doctor, l.type, l.starts, l.ends, l.reason, l.status from clinic.leave_requests l
      join clinic.doctors d on d.id = l.doctor_id order by (l.status = 'pending') desc, l.created_at desc limit 100`),
  })))
  .post('/attendance/:id/correct', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    const b = await readBody(c, z.object({ clockIn: time('Clock-in time'), clockOut: optional(time('Clock-out time')) }));
    if (b.clockOut && b.clockOut <= b.clockIn) fail(422, 'Clock-out must be later than clock-in.', { clockOut: 'Must be later than clock-in.' });
    const [doctor] = await q('select id, name from clinic.doctors where id = $1 for update', [c.req.param('id')]);
    if (!doctor) fail(404, 'Doctor not found.');
    const [state] = await q(`select
        exists (select 1 from clinic.attendance where doctor_id = $1 and (clock_out is null or (clock_in at time zone $2)::date = (now() at time zone $2)::date)) as recorded,
        greatest($3::time, coalesce($4::time, $3::time)) > (now() at time zone $2)::time as future`, [doctor.id, user.timezone, b.clockIn, b.clockOut]);
    if (state.recorded) fail(409, `${doctor.name} already has an attendance record for today.`);
    if (state.future) fail(422, 'Attendance times cannot be in the future.');
    await q(`insert into clinic.attendance (clinic_id, doctor_id, clock_in, clock_out, corrected_by)
      select $1, $2, ((now() at time zone $5)::date + $3::time) at time zone $5, ((now() at time zone $5)::date + $4::time) at time zone $5, $6`,
      [user.clinic_id, doctor.id, b.clockIn, b.clockOut, user.timezone, user.id]);
    await notify(q, user.clinic_id, 'Attendance added', `Today's attendance for ${doctor.name} was entered by ${user.name}.`);
    await audit('attendance_corrected', doctor.name, b);
  }))
  .post('/leave/:id/decision', clinicRoute(ADMIN, async ({ c, q, user, audit }) => {
    const { status } = await readBody(c, z.object({ status: z.enum(['approved', 'declined']) }));
    const [leave] = await q(`update clinic.leave_requests l set status=$2, decided_by=$3, decided_at=now() from clinic.doctors d
      where l.id=$1 and l.status='pending' and d.id = l.doctor_id returning d.name, l.starts, l.ends, l.doctor_id`, [c.req.param('id'), status, user.id]);
    if (!leave) fail(409, 'This request has already been decided.');
    const [{ booked }] = await q("select count(*) as booked from clinic.appointments where doctor_id=$1 and date between $2 and $3 and status='booked'", [leave.doctor_id, leave.starts, leave.ends]);
    await audit(`leave_${status}`, leave.name);
    return { booked: status === 'approved' ? booked : 0 };
  }))

  .get('/audit', clinicRoute(ADMIN, async ({ q }) => ({
    entries: await q('select at, username, action, target, ip from clinic.audit_log order by id desc limit 200'),
  })));
