import { readFile } from 'node:fs/promises';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import api from '../server/app.js';

// Serves the same security headers as production, so a policy problem shows up here first.
const { headers } = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url)));
const app = new Hono();
app.use(async (c, next) => {
  await next();
  for (const h of headers[0].headers) if (h.key !== 'Strict-Transport-Security') c.res.headers.set(h.key, h.value);
});
app.all('/api/*', c => api.fetch(c.req.raw));
app.use('/*', serveStatic({ root: './public' }));
const port = Number(process.env.PORT || 3000);
serve({ fetch: app.fetch, port }, () => console.log(`ClinicDesk is running at http://localhost:${port}`));
