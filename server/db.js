import pg from 'pg';
import { connectionOptions, databaseUrl } from './connection.js';

pg.types.setTypeParser(1082, v => v);                 // date  -> 'YYYY-MM-DD'
pg.types.setTypeParser(1083, v => v.slice(0, 5));     // time  -> 'HH:MM'
pg.types.setTypeParser(1700, Number);                 // numeric (money, vitals)
pg.types.setTypeParser(20, Number);                   // bigint (counts, log ids)

let pool;
export function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      ...connectionOptions(databaseUrl()),
      max: 5,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
    pool.on('error', e => console.error(JSON.stringify({ level: 'error', msg: 'idle db client', error: e.message })));
  }
  return pool;
}
export async function closePool() { await pool?.end(); pool = undefined; }

/** Rows helper: `await q('select ...', [params])` resolves to an array of rows. */
const wrap = client => async (text, params) => (await client.query(text, params)).rows;

async function transaction(setup, fn) {
  const client = await getPool().connect();
  try {
    await client.query('begin');
    await client.query("set local statement_timeout = '15s'");
    await setup(client);
    const result = await fn(wrap(client));
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/** Platform-level access: sign-in and Super Admin only. */
export const asPlatform = fn => transaction(async () => {}, fn);

/** Everything a clinic user does. Postgres row-level security confines it to that clinic. */
export const asClinic = (clinicId, fn) => transaction(async client => {
  await client.query("select set_config('app.clinic_id', $1, true)", [clinicId]);
  await client.query('set local role clinicdesk_app');
}, fn);
