-- ClinicDesk schema. Everything lives in the "clinic" schema (not "public") so that hosts which
-- auto-publish the public schema over HTTP, such as Supabase, never expose patient tables.
create schema clinic;

-- ── Platform ────────────────────────────────────────────────────────────────
create table clinic.clinics (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 2 and 120),
  address text not null default '',
  phone text not null default '',
  email text not null default '',
  timezone text not null default 'Asia/Kolkata',
  status text not null default 'active' check (status in ('active','suspended')),
  -- When false, reception sees prescriptions and follow-up dates but not diagnosis or notes.
  reception_sees_clinical boolean not null default false,
  created_at timestamptz not null default now()
);

create table clinic.users (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid references clinic.clinics(id),
  username text not null check (username ~ '^[a-z0-9][a-z0-9._-]{2,39}$'),
  password_hash text not null,
  display_name text not null check (length(btrim(display_name)) between 1 and 120),
  role text not null check (role in ('superadmin','clinic_admin','receptionist','doctor')),
  active boolean not null default true,
  must_change_password boolean not null default true,
  last_login_at timestamptz,
  created_at timestamptz not null default now(),
  unique (username),
  unique (clinic_id, id),
  check ((role = 'superadmin') = (clinic_id is null))
);

create table clinic.sessions (
  token_hash bytea primary key,             -- SHA-256 of the cookie; the raw token is never stored
  user_id uuid not null references clinic.users(id) on delete cascade,
  clinic_id uuid references clinic.clinics(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on clinic.sessions (user_id);
create index on clinic.sessions (expires_at);

create table clinic.login_attempts (
  id bigint generated always as identity primary key,
  username text not null,
  ip text not null,
  at timestamptz not null default now()
);
create index on clinic.login_attempts (username, at);
create index on clinic.login_attempts (ip, at);

-- ── Clinic data ─────────────────────────────────────────────────────────────
-- Composite (clinic_id, id) foreign keys make it impossible for a row in one clinic to point at
-- a row in another, even if application code gets it wrong.
create table clinic.doctors (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references clinic.clinics(id),
  user_id uuid,
  name text not null check (length(btrim(name)) between 2 and 120),
  speciality text not null check (length(btrim(speciality)) between 2 and 120),
  fee numeric(10,2) not null default 0 check (fee >= 0),
  phone text not null default '',
  active boolean not null default true,
  medicines_enabled boolean not null default true,
  frequency_options text[] not null default array['Once daily','Twice daily','Thrice daily','Every 6 hours','As needed'],
  created_at timestamptz not null default now(),
  unique (clinic_id, id),
  unique (user_id),
  foreign key (clinic_id, user_id) references clinic.users (clinic_id, id)
);

create table clinic.patients (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references clinic.clinics(id),
  name text not null check (length(btrim(name)) between 1 and 120),
  phone text not null check (phone ~ '^\+[0-9]{8,15}$'),
  created_at timestamptz not null default now(),
  unique (clinic_id, id)
);
-- Families share a phone, so a patient is identified by phone and name together.
create unique index patients_identity on clinic.patients (clinic_id, phone, lower(name));
create index patients_name on clinic.patients (clinic_id, lower(name) text_pattern_ops);

create table clinic.daily_counters (
  clinic_id uuid not null references clinic.clinics(id),
  day date not null,
  value integer not null,
  primary key (clinic_id, day)
);

create table clinic.appointments (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references clinic.clinics(id),
  code text not null,
  patient_id uuid not null,
  doctor_id uuid not null,
  date date not null,
  consult_time time,
  registered_time time not null,
  duration_min integer not null default 5 check (duration_min between 1 and 180),
  reason text not null check (length(reason) between 1 and 2000),
  age integer check (age between 0 and 120),
  height_cm numeric(5,1) check (height_cm between 1 and 250),
  weight_kg numeric(5,1) check (weight_kg between 0.1 and 500),
  bp text check (bp ~ '^[0-9]{2,3}/[0-9]{2,3}$'),
  -- "waiting" and "scheduled" are worked out from the clock, so no background job has to flip them.
  status text not null default 'booked' check (status in ('booked','consulting','completed','no_show','cancelled')),
  started_at timestamptz,
  completed_at timestamptz,
  created_by uuid not null,
  created_at timestamptz not null default now(),
  unique (clinic_id, id),
  unique (clinic_id, code),
  foreign key (clinic_id, patient_id) references clinic.patients (clinic_id, id),
  foreign key (clinic_id, doctor_id) references clinic.doctors (clinic_id, id),
  foreign key (clinic_id, created_by) references clinic.users (clinic_id, id)
);
create index appointments_day on clinic.appointments (clinic_id, date desc, created_at desc);
create index appointments_doctor on clinic.appointments (doctor_id, date desc);
create index appointments_patient on clinic.appointments (patient_id, date desc);
-- The database itself guarantees a doctor has one consultation open per day.
create unique index one_consultation_at_a_time on clinic.appointments (doctor_id, date) where status = 'consulting';

create table clinic.payments (
  appointment_id uuid primary key,
  clinic_id uuid not null references clinic.clinics(id),
  amount numeric(10,2) not null check (amount >= 0),
  mode text not null check (mode in ('UPI','Cash','Card','Pay later')),
  status text not null default 'pending' check (status in ('pending','paid','verified')),
  upi_reference text,
  verified_at timestamptz,
  verified_by uuid,
  updated_at timestamptz not null default now(),
  foreign key (clinic_id, appointment_id) references clinic.appointments (clinic_id, id),
  foreign key (clinic_id, verified_by) references clinic.users (clinic_id, id),
  check ((status = 'verified') = (verified_at is not null)),
  constraint pay_later_is_not_paid check (mode <> 'Pay later' or status = 'pending')
);
create index payments_verified on clinic.payments (clinic_id, verified_at) where status = 'verified';
create unique index upi_reference_used_once on clinic.payments (clinic_id, upper(upi_reference)) where upi_reference is not null;

create table clinic.consultations (
  appointment_id uuid primary key,
  clinic_id uuid not null references clinic.clinics(id),
  doctor_id uuid not null,
  diagnosis text not null default '',
  notes text not null default '',
  treatment text not null default '',
  medicines jsonb not null default '[]' check (jsonb_typeof(medicines) = 'array'),
  follow_up_date date,
  follow_up_status text not null default 'pending' check (follow_up_status in ('pending','contacted','booked','completed')),
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  foreign key (clinic_id, appointment_id) references clinic.appointments (clinic_id, id),
  foreign key (clinic_id, doctor_id) references clinic.doctors (clinic_id, id)
);
create index consultations_followup on clinic.consultations (clinic_id, follow_up_date) where follow_up_date is not null;

-- Every earlier version of a clinical record is kept.
create table clinic.consultation_history (
  id bigint generated always as identity primary key,
  clinic_id uuid not null,
  appointment_id uuid not null,
  version integer not null,
  record jsonb not null,
  replaced_at timestamptz not null default now()
);
create index on clinic.consultation_history (clinic_id, appointment_id);

create function clinic.keep_consultation_history() returns trigger language plpgsql as $$
begin
  if (old.diagnosis, old.notes, old.treatment, old.medicines, old.follow_up_date)
     is distinct from (new.diagnosis, new.notes, new.treatment, new.medicines, new.follow_up_date) then
    insert into clinic.consultation_history (clinic_id, appointment_id, version, record)
    values (old.clinic_id, old.appointment_id, old.version, to_jsonb(old));
  end if;
  return new;
end $$;
create trigger consultations_history before update on clinic.consultations
  for each row execute function clinic.keep_consultation_history();

create table clinic.attendance (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references clinic.clinics(id),
  doctor_id uuid not null,
  clock_in timestamptz not null,
  clock_out timestamptz,
  corrected_by uuid,
  foreign key (clinic_id, doctor_id) references clinic.doctors (clinic_id, id),
  foreign key (clinic_id, corrected_by) references clinic.users (clinic_id, id),
  check (clock_out is null or clock_out > clock_in)
);
create index on clinic.attendance (doctor_id, clock_in desc);
create unique index one_open_shift on clinic.attendance (doctor_id) where clock_out is null;

create table clinic.working_hours (
  clinic_id uuid not null references clinic.clinics(id),
  doctor_id uuid not null,
  weekday smallint not null check (weekday between 1 and 7),   -- 1 = Monday
  starts time not null,
  ends time not null,
  primary key (doctor_id, weekday),
  foreign key (clinic_id, doctor_id) references clinic.doctors (clinic_id, id),
  check (ends > starts)
);

create table clinic.leave_requests (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references clinic.clinics(id),
  doctor_id uuid not null,
  type text not null check (type in ('Leave','Holiday','Personal day','Training / conference')),
  starts date not null,
  ends date not null,
  reason text not null default '',
  status text not null default 'pending' check (status in ('pending','approved','declined')),
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  foreign key (clinic_id, doctor_id) references clinic.doctors (clinic_id, id),
  foreign key (clinic_id, decided_by) references clinic.users (clinic_id, id),
  check (ends >= starts)
);
create index on clinic.leave_requests (doctor_id, starts);

create table clinic.notifications (
  id uuid primary key default gen_random_uuid(),
  clinic_id uuid not null references clinic.clinics(id),
  title text not null,
  message text not null,
  dedupe_key text,
  read boolean not null default false,
  remind_at timestamptz,
  created_at timestamptz not null default now(),
  unique (clinic_id, dedupe_key)
);
create index on clinic.notifications (clinic_id, created_at desc);

-- ── Audit trail ─────────────────────────────────────────────────────────────
create table clinic.audit_log (
  id bigint generated always as identity primary key,
  clinic_id uuid references clinic.clinics(id),
  user_id uuid,
  username text,
  action text not null,
  target text,
  detail jsonb not null default '{}',
  ip text,
  at timestamptz not null default now()
);
create index on clinic.audit_log (clinic_id, at desc);

create function clinic.append_only() returns trigger language plpgsql as $$
begin raise exception '% is append-only', tg_table_name; end $$;
create trigger audit_log_append_only before update or delete on clinic.audit_log
  for each row execute function clinic.append_only();
create trigger history_append_only before update or delete on clinic.consultation_history
  for each row execute function clinic.append_only();
