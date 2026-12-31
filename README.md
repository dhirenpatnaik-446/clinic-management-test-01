# ClinicDesk

Appointments, live doctor queues, consultation records, follow-ups and fee reports for clinics. One installation serves many clinics, each kept separate.

## Put it online (Vercel and Supabase)

1. **Connect Supabase** to the project in Vercel, under Storage. This adds `POSTGRES_URL` and `POSTGRES_URL_NON_POOLING`; ClinicDesk finds them by itself.
2. **Choose your first sign-in.** In Vercel, open Settings > Environment Variables and add these two for Production:
   - `CLINICDESK_ADMIN_USERNAME`, such as `your.name`
   - `CLINICDESK_ADMIN_PASSWORD`, at least 10 characters
3. **Push this code to `main`.** The deployment creates the tables and your Super Admin account. If something is missing it stops with a message in the build log, and the previous site stays up.
4. **Check** that `/api/health` on the site says `{"ok":true}`.
5. **Sign in** and choose a new password. Then delete the two `CLINICDESK_ADMIN_` variables from Vercel.
6. **Add your first clinic.** ClinicDesk shows its administrator's sign-in details once, for you to pass on.

Later database changes run by themselves on each production deployment. Preview deployments never change the database's structure, but they may share live data: give Preview its own Supabase project before real patients.

Any other Postgres works too: set `DATABASE_URL`. Functions run in Mumbai (`bom1` in `vercel.json`); keep the database in the same region for speed.

## Work on it locally

```
cp .env.example .env        # then set DATABASE_URL
npm install
npm run db:migrate          # against a local or throwaway database
npm run db:seed-demo        # invented clinic and patients; prints the demo sign-ins
npm run dev                 # http://localhost:3000
npm test                    # needs TEST_DATABASE_URL; erases that database
```

## Who can do what

| | Reception | Clinic administrator | Doctor | Super Admin |
|---|---|---|---|---|
| Book, run the queue, take payments, follow-ups | Yes | Yes | Own patients' status only | No |
| Treatment, medicines, follow-up date | Read | Read | Own patients; earlier visits at the clinic | No |
| Diagnosis and notes | Only if the clinic allows it | Read | Own patients; earlier visits at the clinic | No |
| Fee reports, staff, clinic details, activity log | No | Yes | No | No |
| Change a payment already verified | No | Yes | No | No |
| Add or suspend clinics | No | No | No | Yes |

## How it is put together

- `public/`: the screens. Plain HTML, CSS and JavaScript, no build step. Values placed in `` html`...` `` are escaped automatically.
- `server/`: the API. `http.js` checks sign-in and role for every route; `db.js` runs clinic requests as a restricted database role.
- `db/migrations/`: numbered database changes. Never edit one that has run; add `003_....sql` and run `npm run db:migrate`.
- `api/index.js` and `vercel.json`: the Vercel entry point, security headers and region.

Clinic isolation is enforced twice: by the queries, and by Postgres row-level security, so a mistake in a query cannot show one clinic another's patients. Use `asClinic` for anything a clinic user does. `asPlatform` skips that protection and is only for sign-in and Super Admin.

## Before the first real patient

- Turn on point-in-time recovery for the database and **practise restoring it once**.
- Point an uptime monitor at `/api/health`, and send Vercel logs somewhere that alerts you.
- Have a lawyer review your duties under India's Digital Personal Data Protection Act: consent, privacy notice, retention, breach reporting, and a contract with each clinic.
- Commission an independent security test.
