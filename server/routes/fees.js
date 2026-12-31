import { Hono } from 'hono';
import { ADMIN, check, clinicRoute } from '../http.js';
import { date, optional, z } from '../fields.js';
import { workbook } from '../xlsx.js';

const filters = z.object({
  from: optional(date('Start date')), to: optional(date('End date')), doctor: optional(z.guid()),
  group: z.enum(['day', 'month', 'year']).default('day'),
}).refine(f => !f.from || !f.to || f.from <= f.to, 'The start date must be before the end date.');

async function report({ c, q, user }) {
  const f = check(filters, c.req.query());
  // Collections count on the day the money was verified, not the day the patient registered.
  const day = '(pay.verified_at at time zone $1)::date';
  const from = `clinic.payments pay join clinic.appointments a on a.id = pay.appointment_id
    where pay.status = 'verified' and pay.amount > 0 and ($2::uuid is null or a.doctor_id = $2)`;
  const range = `${from} and ($3::date is null or ${day} >= $3) and ($4::date is null or ${day} <= $4)`;
  const args = [user.timezone, f.doctor, f.from, f.to];
  const [lifetime] = await q(`select coalesce(sum(pay.amount),0) as total from ${from} and $1::text is not null`, args.slice(0, 2));
  const [period] = await q(`select coalesce(sum(pay.amount),0) as total, count(*) as count from ${range}`, args);
  const groups = await q(`select to_char(${day}, '${{ day: 'YYYY-MM-DD', month: 'YYYY-MM', year: 'YYYY' }[f.group]}') as key, count(*) as count, sum(pay.amount) as total,
      coalesce(sum(pay.amount) filter (where pay.mode='UPI'),0) as upi, coalesce(sum(pay.amount) filter (where pay.mode='Cash'),0) as cash,
      coalesce(sum(pay.amount) filter (where pay.mode='Card'),0) as card from ${range} group by 1 order by 1`, args);
  const transactions = limit => q(`select a.code, p.name as patient, p.phone, d.name as doctor, ${day} as date, pay.mode, pay.upi_reference, pay.amount
    from clinic.payments pay join clinic.appointments a on a.id = pay.appointment_id join clinic.patients p on p.id = a.patient_id join clinic.doctors d on d.id = a.doctor_id
    where pay.status='verified' and pay.amount > 0 and ($2::uuid is null or a.doctor_id = $2) and ($3::date is null or ${day} >= $3) and ($4::date is null or ${day} <= $4)
    order by pay.verified_at desc limit ${limit}`, args);
  return { f, lifetime: lifetime.total, total: period.total, count: period.count, groups, transactions };
}

export default new Hono()
  .get('/fees', clinicRoute(ADMIN, async ctx => {
    const r = await report(ctx);
    return { lifetime: r.lifetime, total: r.total, count: r.count, groups: r.groups, transactions: await r.transactions(200) };
  }))
  .get('/fees/export', clinicRoute(ADMIN, async ctx => {
    const { q, audit, user } = ctx, r = await report(ctx);
    const doctor = r.f.doctor ? (await q('select name from clinic.doctors where id=$1', [r.f.doctor]))[0]?.name : 'All doctors';
    const period = r.f.from || r.f.to ? `${r.f.from ?? 'start'} to ${r.f.to ?? 'today'}` : 'Lifetime';
    const file = workbook([
      { name: 'Fee Summary', header: 0, moneyCells: ['B6', 'B7', 'B9'], rows: [
        ['Fee collection report', ''], ['Clinic', user.clinic_name], ['Doctor', doctor ?? ''], ['Reporting period', period],
        ['Generated', new Date().toLocaleString('en-IN', { timeZone: user.timezone })], ['Lifetime collection', r.lifetime],
        ['Collection in this period', r.total], ['Verified payments', r.count], ['Average payment', r.count ? Math.round(r.total / r.count * 100) / 100 : 0]] },
      { name: 'Collection Breakdown', header: 0, money: [2, 3, 4, 5], rows: [['Period', 'Payments', 'UPI', 'Cash', 'Card', 'Total'],
        ...r.groups.map(g => [g.key, g.count, g.upi, g.cash, g.card, g.total])] },
      { name: 'Transaction Register', header: 0, money: [7], rows: [['Appointment ID', 'Patient', 'Phone', 'Doctor', 'Verified on', 'Payment mode', 'UPI reference', 'Amount'],
        ...(await r.transactions(20000)).map(t => [t.code, t.patient, t.phone, t.doctor, t.date, t.mode, t.upi_reference ?? '', t.amount])] },
    ]);
    await audit('fees_exported', period, { payments: r.count });
    return new Response(file, { headers: {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-disposition': `attachment; filename="${user.clinic_name.replace(/[^a-z0-9]+/gi, '_')}_fees_${new Date().toISOString().slice(0, 10)}.xlsx"`,
    } });
  }));
