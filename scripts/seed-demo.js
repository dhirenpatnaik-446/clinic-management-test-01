import { asPlatform, closePool } from '../server/db.js';
import { hashPassword, temporaryPassword } from '../server/security.js';

// Fills an empty development database with an invented clinic. Never run it against a live one.
if (process.env.NODE_ENV === 'production' || process.env.VERCEL) { console.error('Demo data is for development only.'); process.exit(1); }
const password = process.env.DEMO_PASSWORD || temporaryPassword();
const hash = await hashPassword(password);

await asPlatform(async q => {
  const [{ n }] = await q('select count(*) as n from clinic.clinics');
  if (n) throw new Error('This database already has clinics in it, so no demo data was added.');
  await q(`insert into clinic.users (username, password_hash, display_name, role, must_change_password) values ('demo.super',$1,'Platform Owner','superadmin',false)`, [hash]);
  const [{ id: clinic }] = await q(`insert into clinic.clinics (name, address, phone, email) values ('Sunrise Clinic','14 Lake View Road, Bhubaneswar','+919000000001','desk@sunrise.example') returning id`);
  const user = async (username, name, role) => (await q('insert into clinic.users (clinic_id, username, password_hash, display_name, role, must_change_password) values ($1,$2,$3,$4,$5,false) returning id', [clinic, username, hash, name, role]))[0].id;
  await user('demo.admin', 'Kavita Rao', 'clinic_admin');
  const desk = await user('demo.reception', 'Meera Das', 'receptionist');
  const doctors = [];
  for (const [u, name, spec, fee] of [['demo.anand', 'Dr. Anand Mishra', 'General Physician', 500], ['demo.farah', 'Dr. Farah Khan', 'Dermatologist', 600], ['demo.joseph', 'Dr. Joseph Mathew', 'Cardiologist', 800]]) {
    const uid = await user(u, name, 'doctor');
    const [{ id }] = await q('insert into clinic.doctors (clinic_id, user_id, name, speciality, fee) values ($1,$2,$3,$4,$5) returning id', [clinic, uid, name, spec, fee]);
    doctors.push({ id, fee });
    if (spec !== 'Cardiologist') await q("insert into clinic.attendance (clinic_id, doctor_id, clock_in) values ($1,$2, now() - interval '70 minutes')", [clinic, id]);
    for (const day of [1, 2, 3, 4, 5]) await q("insert into clinic.working_hours values ($1,$2,$3,'09:00','17:00')", [clinic, id, day]);
  }
  const names = ['Ravi Shankar', 'Sunita Behera', 'Imran Ali', 'Lakshmi Nair', 'Deepak Sahoo', 'Anita George', 'Prakash Patra', 'Nisha Verma', 'Arjun Reddy', 'Fatima Sheikh', 'Manoj Kumar', 'Priya Mohanty'];
  const reasons = ['Fever for three days', 'Itchy rash on both arms', 'Chest tightness when climbing stairs', 'Follow-up for blood pressure', 'Persistent cough', 'Stomach pain after meals'];
  const patients = [];
  for (const [i, name] of names.entries()) patients.push((await q('insert into clinic.patients (clinic_id, name, phone) values ($1,$2,$3) returning id', [clinic, name, `+9190000001${String(i).padStart(2, '0')}`]))[0].id);
  let serial = 0;
  const visit = async (ago, i, status, minutes, pay = 'verified') => {
    const doctor = doctors[i % 3], mode = ['UPI', 'Cash', 'Card'][(i + ago) % 3];
    const [{ id }] = await q(`insert into clinic.appointments (clinic_id, code, patient_id, doctor_id, date, registered_time, duration_min, reason, age, height_cm, weight_kg, bp, status, started_at, completed_at, created_by, created_at)
      select $1, 'CD-' || to_char(d,'YYYYMMDD') || '-' || $2, $3, $4, d, greatest(time '00:00', (now() at time zone 'Asia/Kolkata')::time - case when (now() at time zone 'Asia/Kolkata')::time > time '02:00' then make_interval(mins => $6) else interval '0' end), 10, $7, $8, 165, 64, '122/80', $9,
        case when $9 = 'consulting' then now() - interval '4 minutes' when $9='completed' then now() - make_interval(days => $5, mins => 40) end,
        case when $9 = 'completed' then now() - make_interval(days => $5, mins => 30) end, $10, now() - make_interval(days => $5, mins => $6)
      from (select (now() at time zone 'Asia/Kolkata')::date - $5::int as d) x returning id`,
      [clinic, String(++serial).padStart(3, '0'), patients[(i + ago) % patients.length], doctor.id, ago, minutes, reasons[(i + ago) % reasons.length], 24 + i * 4, status, desk]);
    await q(`insert into clinic.payments (appointment_id, clinic_id, amount, mode, status, upi_reference, verified_at, verified_by)
      values ($1,$2,$3,$4,$5,$6, case when $5='verified' then now() - make_interval(days => $7) end, case when $5='verified' then $8::uuid end)`,
      [id, clinic, doctor.fee, mode, pay, mode === 'UPI' ? `4021${String(700000 + serial)}` : null, ago, desk]);
    if (status === 'completed') await q(`insert into clinic.consultations (appointment_id, clinic_id, doctor_id, diagnosis, notes, treatment, medicines, follow_up_date)
      values ($1,$2,$3,'Seasonal viral infection','Alert, chest clear.','Rest and fluids.','[{"name":"Paracetamol 500 mg","dose":"1 tablet","frequency":"Twice daily"}]', (now() at time zone 'Asia/Kolkata')::date + $4::int)`,
      [id, clinic, doctor.id, 3 - ago + (i % 4)]);
  };
  for (let ago = 24; ago > 0; ago--) for (let i = 0; i < 3 + (ago * 7) % 5; i++) await visit(ago, i, 'completed', 60 + i * 9);
  await visit(0, 0, 'completed', 80); await visit(0, 1, 'completed', 75);
  await visit(0, 3, 'consulting', 60); await visit(0, 6, 'booked', 50); await visit(0, 9, 'booked', 41, 'pending');
  await visit(0, 4, 'booked', 35, 'paid'); await visit(0, 7, 'booked', 22); await visit(0, 5, 'booked', 15, 'paid');
  await q("insert into clinic.daily_counters select $1, (now() at time zone 'Asia/Kolkata')::date, $2", [clinic, serial]);
  await q("insert into clinic.leave_requests (clinic_id, doctor_id, type, starts, ends, reason) select $1,$2,'Training / conference', current_date + 9, current_date + 11,'Cardiology conference'", [clinic, doctors[2].id]);
  await q("insert into clinic.notifications (clinic_id, title, message) values ($1,'New leave request','Dr. Joseph Mathew asked for time off for a conference.')", [clinic]);
});
await closePool();
console.log(`Demo clinic ready. Password for every demo account: ${password}
  demo.reception   reception
  demo.admin       clinic administrator
  demo.anand       doctor (also demo.farah, demo.joseph)
  demo.super       super admin`);
