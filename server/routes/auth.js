import { Hono } from 'hono';
import { asPlatform } from '../db.js';
import { DUMMY_HASH, hashPassword, hashToken, newToken, passwordProblem, verifyPassword } from '../security.js';
import { SESSION_HOURS, auditor, clearToken, clientIp, currentUser, fail, readBody, readToken, writeToken } from '../http.js';
import { z } from '../fields.js';

const publicUser = u => ({
  name: u.name, username: u.username, role: u.role, clinicName: u.clinic_name, timezone: u.timezone,
  mustChangePassword: u.must_change_password,
});
async function startSession(q, c, user) {
  const token = newToken();
  await q(`insert into clinic.sessions (token_hash, user_id, clinic_id, expires_at)
           values ($1,$2,$3, now() + make_interval(hours => $4))`, [hashToken(token), user.id, user.clinic_id, SESSION_HOURS]);
  writeToken(c, token);
}

export default new Hono()
  .post('/login', async c => {
    const { username, password } = await readBody(c, z.object({
      username: z.string().trim().toLowerCase().min(1, 'Enter your username.').max(100),
      password: z.string().min(1, 'Enter your password.').max(200),
    }));
    const ip = clientIp(c);
    // The attempt is committed on its own before anything is counted. Counting in the same transaction would
    // let simultaneous guesses miss one another and slip past the limit.
    await asPlatform(q => q('insert into clinic.login_attempts (username, ip) values ($1,$2)', [username, ip]));
    const limits = await asPlatform(async q => {
      await q("delete from clinic.login_attempts where at < now() - interval '1 day'");
      await q("delete from clinic.sessions where expires_at < now()");
      return (await q(`select count(*) filter (where username = $1 and ip = $2) as pair,
          count(*) filter (where username = $1) as name, count(*) filter (where ip = $2) as ip
        from clinic.login_attempts where at > now() - interval '15 minutes' and (username = $1 or ip = $2)`, [username, ip]))[0];
    });
    if (limits.pair > 6 || limits.name > 40 || limits.ip > 60) fail(429, 'Too many sign-in attempts. Wait 15 minutes, then try again.');

    const [user] = await asPlatform(q => q(`
      select u.id, u.username, u.display_name as name, u.role, u.clinic_id, u.password_hash, u.active, u.must_change_password,
             c.name as clinic_name, c.timezone, c.status as clinic_status
      from clinic.users u left join clinic.clinics c on c.id = u.clinic_id where u.username = $1`, [username]));
    const correct = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !correct || !user.active) {
      if (user) await asPlatform(q => auditor(q, c, user)('sign_in_failed'));
      fail(401, 'That username and password do not match.');
    }
    if (user.clinic_status === 'suspended') fail(403, 'This clinic account is suspended. Contact ClinicDesk support.');
    await asPlatform(async q => {
      const old = readToken(c);
      if (old) await q('delete from clinic.sessions where token_hash = $1', [hashToken(old)]);
      await q('delete from clinic.login_attempts where username = $1 and ip = $2', [username, ip]);
      await q('update clinic.users set last_login_at = now() where id = $1', [user.id]);
      await startSession(q, c, user);
      await auditor(q, c, user)('sign_in');
    });
    return c.json(publicUser(user));
  })
  .post('/logout', async c => {
    const token = readToken(c);
    if (token) await asPlatform(q => q('delete from clinic.sessions where token_hash = $1', [hashToken(token)]));
    clearToken(c);
    return c.json({ ok: true });
  })
  .get('/me', async c => {
    const user = await currentUser(c);
    if (!user) fail(401, 'Not signed in.');
    return c.json(publicUser(user));
  })
  .post('/password', async c => {
    const user = await currentUser(c);
    if (!user) fail(401, 'Your session has ended. Sign in again.');
    const { current, next } = await readBody(c, z.object({ current: z.string().min(1, 'Enter your current password.').max(200), next: z.string().max(200) }));
    const problem = passwordProblem(next, user.username);
    if (problem) fail(422, problem, { next: problem });
    if (current === next) fail(422, 'Choose a password you have not just been using.', { next: 'Choose a different password.' });
    const [{ password_hash }] = await asPlatform(q => q('select password_hash from clinic.users where id = $1', [user.id]));
    if (!(await verifyPassword(current, password_hash))) fail(422, 'The current password is not right.', { current: 'The current password is not right.' });
    const hash = await hashPassword(next);
    await asPlatform(async q => {
      await q('update clinic.users set password_hash = $2, must_change_password = false where id = $1', [user.id, hash]);
      await q('delete from clinic.sessions where user_id = $1', [user.id]);   // signs out every other device
      await startSession(q, c, user);
      await auditor(q, c, user)('password_changed');
    });
    return c.json(publicUser({ ...user, must_change_password: false }));
  });
