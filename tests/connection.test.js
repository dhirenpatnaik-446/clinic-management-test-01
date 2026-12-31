import assert from 'node:assert/strict';
import { test } from 'node:test';
import { connectionOptions } from '../server/connection.js';

test('Supabase addresses use its certificate and always verify', () => {
  const o = connectionOptions('postgres://postgres.abc:p%40ss@aws-0-ap-south-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x');
  assert.equal(o.ssl.rejectUnauthorized, true);
  assert.equal(o.ssl.ca.match(/BEGIN CERTIFICATE/g).length, 2);
  assert.ok(!o.connectionString.includes('sslmode')); assert.ok(o.connectionString.includes('p%40ss@'));
});
test('other hosts verify too, and "no-verify" in an address is ignored', () => {
  assert.deepEqual(connectionOptions('postgres://a:b@db.example.com/x?sslmode=no-verify').ssl, { rejectUnauthorized: true });
  assert.deepEqual(connectionOptions('postgres://a:b@supabase.com.evil.example/x').ssl, { rejectUnauthorized: true });
  assert.throws(() => connectionOptions(undefined), /Connect Supabase/);
});
