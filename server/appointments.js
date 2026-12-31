// "waiting" / "scheduled" / "unmarked" are derived from the clinic's clock. $TZ is replaced by a bound parameter.
export const statusSql = tz => `case
  when a.status <> 'booked' then a.status
  when a.date < (now() at time zone ${tz})::date then 'unmarked'
  when a.date > (now() at time zone ${tz})::date then 'scheduled'
  when a.consult_time > (now() at time zone ${tz})::time then 'scheduled'
  else 'waiting' end`;

export const listColumns = tz => `a.id, a.code, a.date, a.consult_time, a.registered_time, a.duration_min, a.reason,
  a.started_at, a.completed_at, a.created_at, a.doctor_id, p.name as patient, p.phone, d.name as doctor, d.speciality,
  pay.amount, pay.mode as payment_mode, pay.status as payment_status, pay.upi_reference,
  ${statusSql(tz)} as status, (k.appointment_id is not null) as has_record`;
export const listFrom = `clinic.appointments a
  join clinic.patients p on p.id = a.patient_id join clinic.doctors d on d.id = a.doctor_id
  join clinic.payments pay on pay.appointment_id = a.id left join clinic.consultations k on k.appointment_id = a.id`;

/** Puts one doctor's day in calling order and estimates each patient's wait in minutes. */
export function arrangeQueue(rows, now = Date.now()) {
  const active = rows.filter(r => ['waiting', 'scheduled', 'consulting'].includes(r.status))
    .sort((a, b) => (b.status === 'consulting') - (a.status === 'consulting')
      || (a.consult_time ?? a.registered_time).localeCompare(b.consult_time ?? b.registered_time)
      || a.created_at - b.created_at);
  let ahead = 0, position = 0;
  const busy = active[0]?.status === 'consulting';
  return active.map(r => {
    if (r.status === 'consulting') {
      const elapsed = Math.floor((now - r.started_at) / 60000);
      ahead += Math.max(0, r.duration_min - elapsed);
      return { ...r, position: 0, remaining_min: Math.max(0, r.duration_min - elapsed), overrun_min: Math.max(0, elapsed - r.duration_min), can_start: false };
    }
    position += 1;
    const wait = ahead;
    ahead += r.duration_min;
    // Someone due later can be called early only when nobody is ahead of them.
    return { ...r, position, wait_min: wait, can_start: !busy && (r.status === 'waiting' || position === 1) };
  });
}
