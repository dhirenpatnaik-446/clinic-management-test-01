import { Hono } from 'hono';
import { fail, platformRoute, readBody } from '../http.js';
import { hashPassword, temporaryPassword } from '../security.js';
import { optionalPhone, optionalText, text, username, z } from '../fields.js';

// Super Admin manages clinic accounts. By design there is no route here that returns patient data.
export default new Hono()
  .get('/clinics', platformRoute(async ({ q }) => ({
    clinics: await q(`
      select c.id, c.name, c.phone, c.status, c.created_at,
        (select count(*) from clinic.users u where u.clinic_id = c.id and u.active) as users,
        (select count(*) from clinic.doctors d where d.clinic_id = c.id and d.active) as doctors,
        (select count(*) from clinic.appointments a where a.clinic_id = c.id and a.created_at > now() - interval '30 days') as appointments_30d,
        (select max(u.last_login_at) from clinic.users u where u.clinic_id = c.id) as last_active,
        (select u.username from clinic.users u where u.clinic_id = c.id and u.role = 'clinic_admin' order by u.created_at limit 1) as admin_username
      from clinic.clinics c order by c.created_at desc`),
  })))
  .post('/clinics', platformRoute(async ({ c, q, audit }) => {
    const body = await readBody(c, z.object({
      name: text('Clinic name', 120, 2), phone: optionalPhone, address: optionalText(300),
      adminName: text('Administrator name', 120), adminUsername: username,
    }));
    const [clinic] = await q('insert into clinic.clinics (name, phone, address) values ($1,$2,$3) returning id', [body.name, body.phone, body.address]);
    const password = temporaryPassword();
    await q(`insert into clinic.users (clinic_id, username, password_hash, display_name, role) values ($1,$2,$3,$4,'clinic_admin')`,
      [clinic.id, body.adminUsername, await hashPassword(password), body.adminName]);
    await audit('clinic_created', body.name, {}, clinic.id);
    return { id: clinic.id, username: body.adminUsername, password };
  }))
  .patch('/clinics/:id', platformRoute(async ({ c, q, audit }) => {
    const { status } = await readBody(c, z.object({ status: z.enum(['active', 'suspended']) }));
    const [clinic] = await q('update clinic.clinics set status = $2 where id = $1 returning id, name', [c.req.param('id'), status]);
    if (!clinic) fail(404, 'Clinic not found.');
    if (status === 'suspended') await q('delete from clinic.sessions where clinic_id = $1', [clinic.id]);
    await audit(`clinic_${status}`, clinic.name, {}, clinic.id);
  }))
  .post('/clinics/:id/reset-admin', platformRoute(async ({ c, q, audit }) => {
    const password = temporaryPassword();
    const [user] = await q(`update clinic.users set password_hash = $2, must_change_password = true, active = true
      where id = (select id from clinic.users where clinic_id = $1 and role = 'clinic_admin' order by created_at limit 1)
      returning id, username`, [c.req.param('id'), await hashPassword(password)]);
    if (!user) fail(404, 'This clinic has no administrator account.');
    await q('delete from clinic.sessions where user_id = $1', [user.id]);
    await audit('password_reset', user.username, {}, c.req.param('id'));
    return { username: user.username, password };
  }))
  .get('/audit', platformRoute(async ({ q }) => ({
    entries: await q(`select l.at, l.username, l.action, l.target, l.ip, c.name as clinic
      from clinic.audit_log l left join clinic.clinics c on c.id = l.clinic_id
      where l.action in ('sign_in','sign_in_failed','password_changed','password_reset','clinic_created','clinic_active','clinic_suspended','staff_created','staff_updated')
      order by l.id desc limit 200`),
  })));
