import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { asPlatform } from './db.js';
import { HttpError } from './http.js';
import auth from './routes/auth.js';
import platform from './routes/platform.js';
import settings from './routes/settings.js';
import reception from './routes/reception.js';
import doctor from './routes/doctor.js';
import fees from './routes/fees.js';

// Database rules that a person can trip over, in words they can act on.
const CONSTRAINTS = {
  users_username_key: [409, 'That username is taken. Try adding your clinic name, such as sunrise.reception.', 'username'],
  one_consultation_at_a_time: [409, 'This doctor already has a patient in consultation.'],
  upi_reference_used_once: [409, 'That UPI reference is already recorded against another appointment.', 'upiReference'],
};

const app = new Hono().basePath('/api');

app.use(async (c, next) => {
  c.set('requestId', randomUUID());
  // Cross-site request forgery guard, on top of the SameSite=Strict cookie.
  if (!['GET', 'HEAD'].includes(c.req.method)) {
    const origin = c.req.header('origin');
    const host = c.req.header('x-forwarded-host') ?? c.req.header('host') ?? new URL(c.req.url).host;
    let same = false;
    try { same = new URL(origin).host === host; } catch { /* missing or malformed Origin */ }
    if (!same) return c.json({ error: 'This request did not come from ClinicDesk.' }, 403);
    if (!c.req.header('content-type')?.startsWith('application/json')) return c.json({ error: 'Unsupported request.' }, 415);
  }
  await next();
  c.res.headers.set('cache-control', 'no-store');
  c.res.headers.set('x-content-type-options', 'nosniff');
  c.res.headers.set('x-request-id', c.get('requestId'));
});
app.use(bodyLimit({ maxSize: 100 * 1024, onError: c => c.json({ error: 'That is too much text to save at once.' }, 413) }));

app.get('/health', async c => { await asPlatform(q => q('select 1 from clinic.clinics limit 1')); return c.json({ ok: true }); });
app.route('/auth', auth);
app.route('/platform', platform);
app.route('/doctor', doctor);
app.route('/', settings);
app.route('/', reception);
app.route('/', fees);

app.notFound(c => c.json({ error: 'Not found.' }, 404));
app.onError((error, c) => {
  if (error instanceof HttpError) return c.json({ error: error.message, fields: error.fields }, error.status);
  const known = CONSTRAINTS[error.constraint];
  if (known) return c.json({ error: known[1], fields: known[2] ? { [known[2]]: known[1] } : undefined }, known[0]);
  // Log enough to find the fault. Postgres "detail" can quote patient data, so it is left out on purpose.
  console.error(JSON.stringify({ level: 'error', requestId: c.get('requestId'), method: c.req.method, route: c.req.path.replace(/[0-9a-f-]{36}/g, ':id'),
    error: error.message, code: error.code, constraint: error.constraint, stack: error.stack?.split('\n').slice(1, 4).map(s => s.trim()) }));
  return c.json({ error: `Something went wrong on our side. Try again, and quote ${c.get('requestId').slice(0, 8)} if it keeps happening.` }, 500);
});
export default app;
