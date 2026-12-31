import { readFileSync } from 'node:fs';

// Vercel's Supabase integration sets POSTGRES_URL (pooled) and POSTGRES_URL_NON_POOLING. Neon and others set DATABASE_URL.
export const databaseUrl = () => process.env.DATABASE_URL || process.env.POSTGRES_URL;
export const migrationUrl = () => process.env.DATABASE_URL
  ? process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
  : process.env.POSTGRES_URL_NON_POOLING || process.env.POSTGRES_URL;

// Supabase signs its certificates with its own authority, which Node does not know. These are its public
// certificates, from github.com/supabase/cli. Read here by literal path so Vercel includes the file.
const supabaseCa = readFileSync(new URL('../db/certs/supabase-ca.pem', import.meta.url), 'utf8');

/** pg options that always check the server's certificate, except for a database on this computer. */
export function connectionOptions(address) {
  if (!address) throw new Error('No database address found. Connect Supabase to this Vercel project, or set DATABASE_URL.');
  const url = new URL(address);
  // An sslmode in the address would silently override the certificate settings below.
  for (const name of ['sslmode', 'sslrootcert', 'supa', 'pgbouncer', 'workaround']) url.searchParams.delete(name);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const supabase = /\.supabase\.(com|co)$/.test(url.hostname);
  const ca = process.env.DATABASE_CA || (supabase ? supabaseCa : undefined);
  const ssl = local && !process.env.DATABASE_CA ? false : { rejectUnauthorized: true, ...(ca && { ca }) };
  return { connectionString: url.toString(), ssl };
}
