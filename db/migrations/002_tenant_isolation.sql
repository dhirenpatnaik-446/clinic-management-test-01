-- Clinic requests run as clinicdesk_app, a role that can only see rows for the clinic named in
-- app.clinic_id. A query that forgets its "where clinic_id" returns nothing from other clinics.
do $$ begin
  if not exists (select from pg_roles where rolname = 'clinicdesk_app') then
    create role clinicdesk_app nologin;
  end if;
  execute format('grant clinicdesk_app to %I', current_user);
end $$;

grant usage on schema clinic to clinicdesk_app;

create function clinic.current_clinic() returns uuid language sql stable as
$$ select nullif(current_setting('app.clinic_id', true), '')::uuid $$;

do $$ declare t text; begin
  foreach t in array array['users','sessions','doctors','patients','daily_counters','appointments','payments',
    'consultations','consultation_history','attendance','working_hours','leave_requests','notifications','audit_log'] loop
    execute format('alter table clinic.%I enable row level security', t);
    execute format('create policy own_clinic on clinic.%I to clinicdesk_app
      using (clinic_id = clinic.current_clinic()) with check (clinic_id = clinic.current_clinic())', t);
  end loop;
end $$;
alter table clinic.clinics enable row level security;
create policy own_clinic on clinic.clinics to clinicdesk_app using (id = clinic.current_clinic());
alter table clinic.login_attempts enable row level security;   -- no policy: clinics cannot see it

grant select on clinic.clinics to clinicdesk_app;
grant update (name, address, phone, email, reception_sees_clinical) on clinic.clinics to clinicdesk_app;
-- Clinic requests can set a password hash but can never read one.
grant select (id, clinic_id, username, display_name, role, active, must_change_password, last_login_at, created_at),
      insert (clinic_id, username, password_hash, display_name, role),
      update (password_hash, display_name, active, must_change_password) on clinic.users to clinicdesk_app;
grant select (user_id, clinic_id), delete on clinic.sessions to clinicdesk_app;
grant select, insert, update on clinic.doctors, clinic.patients, clinic.daily_counters, clinic.appointments,
      clinic.payments, clinic.consultations, clinic.attendance, clinic.leave_requests, clinic.notifications to clinicdesk_app;
grant select, insert, delete on clinic.working_hours to clinicdesk_app;
grant select, insert on clinic.consultation_history, clinic.audit_log to clinicdesk_app;
