// Runs on every Vercel deployment. If it fails, Vercel keeps serving the previous deployment.
import { asPlatform, closePool } from '../server/db.js';
import { migrationUrl } from '../server/connection.js';
import { hashPassword, passwordProblem } from '../server/security.js';
import { migrate } from './migrate.js';

if (process.env.VERCEL_ENV !== 'production') {
  // A preview often shares the live database, so it must never change its structure.
  console.log('Preview deployment: the database was left as it is.');
  process.exit(0);
}
try {
  await migrate(migrationUrl());
  const username = (process.env.CLINICDESK_ADMIN_USERNAME ?? '').trim().toLowerCase(), password = process.env.CLINICDESK_ADMIN_PASSWORD ?? '';
  const [{ n }] = await asPlatform(q => q("select count(*) as n from clinic.users where role = 'superadmin'"));
  if (n) console.log('Database is up to date.');
  else {
    if (!username || !password) throw new Error('Add CLINICDESK_ADMIN_USERNAME and CLINICDESK_ADMIN_PASSWORD in Vercel, under Settings > Environment Variables, then redeploy. They create your first sign-in.');
    if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) throw new Error('CLINICDESK_ADMIN_USERNAME must be 3 to 40 letters, numbers, dots or dashes.');
    const problem = passwordProblem(password, username);
    if (problem) throw new Error(`CLINICDESK_ADMIN_PASSWORD: ${problem}`);
    const hash = await hashPassword(password);
    await asPlatform(q => q("insert into clinic.users (username, password_hash, display_name, role) values ($1,$2,'Super Admin','superadmin')", [username, hash]));
    console.log('Super Admin created. Sign in, choose a new password, then delete the two CLINICDESK_ADMIN variables from Vercel.');
  }
} catch (error) {
  console.error(`\nSetup stopped: ${error.message}${error.code ? ` (${error.code})` : ''}\nThe site was not changed.\n`);
  process.exitCode = 1;
} finally { await closePool().catch(() => {}); }
