import { readdir, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import pg from 'pg';
import { connectionOptions, migrationUrl } from '../server/connection.js';

const dir = new URL('../db/migrations/', import.meta.url);

export async function migrate(address) {
  const client = new pg.Client(connectionOptions(address));
  await client.connect();
  try {
    await client.query('select pg_advisory_lock(727274)');   // two deploys cannot migrate at once
    await client.query('create schema if not exists clinic_meta');
    await client.query('create table if not exists clinic_meta.migrations (name text primary key, applied_at timestamptz not null default now())');
    const done = new Set((await client.query('select name from clinic_meta.migrations')).rows.map(r => r.name));
    for (const name of (await readdir(dir)).filter(f => f.endsWith('.sql')).sort()) {
      if (done.has(name)) continue;
      await client.query('begin');
      try {
        await client.query(await readFile(new URL(name, dir), 'utf8'));
        await client.query('insert into clinic_meta.migrations (name) values ($1)', [name]);
        await client.query('commit');
        console.log(`applied ${name}`);
      } catch (error) { await client.query('rollback'); throw error; }
    }
  } finally { await client.end(); }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  await migrate(migrationUrl());
  console.log('Database is up to date.');
}
