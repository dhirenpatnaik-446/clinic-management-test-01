import { asPlatform, closePool } from '../server/db.js';
import { hashPassword, temporaryPassword } from '../server/security.js';

const username = (process.argv[2] || '').toLowerCase();
if (!/^[a-z0-9][a-z0-9._-]{2,39}$/.test(username)) { console.error('Usage: npm run admin:create -- <username>'); process.exit(1); }
const password = temporaryPassword();
const hash = await hashPassword(password);
await asPlatform(q => q(`insert into clinic.users (username, password_hash, display_name, role) values ($1,$2,'Super Admin','superadmin')`, [username, hash]));
await closePool();
console.log(`Super Admin created.\n  Username: ${username}\n  Temporary password: ${password}\nYou will be asked to choose a new one at first sign-in.`);
