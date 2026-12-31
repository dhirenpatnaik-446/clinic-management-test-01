import { $, act, addDays, api, clock, confirm, day, dialog, field, head, html, input, minutes, moment, money, on, onSubmit, phone, plural, put, select, send, showPassword, tag, toast, today } from '../ui.js';

const DAYS = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

// ── Attendance and leave (reception sees it, administrators act on it) ──
export async function attendance(page, { user, every }) {
  const admin = user.role === 'clinic_admin';
  let data = await api('/attendance');
  put(page, html`${head('Doctor attendance', 'Who is on duty, their usual hours and time off.')}<div class="stack" data-live></div>`);
  const draw = () => put($('[data-live]', page), html`<div class="sheet scroll">${data.doctors.length ? html`<table><thead><tr><th>Doctor</th><th>Now</th><th>Worked today</th><th>Usual hours</th>${admin && html`<th></th>`}</tr></thead><tbody>
      ${data.doctors.map(d => html`<tr><td><strong>${d.name}</strong></td><td>${d.on_duty ? html`<span class="tag good">On duty</span><small>Since ${moment(d.clock_in)}</small>` : html`<span class="tag">Off duty</span>${d.clock_out && html`<small>Left ${moment(d.clock_out)}</small>`}`}</td><td>${minutes(d.worked_minutes)}</td>
        <td>${d.hours.length ? d.hours.map(h => html`<small>${DAYS[h.weekday]} ${clock(h.starts)} to ${clock(h.ends)}</small>`) : 'Not set'}</td>${admin && html`<td>${!d.on_duty && !d.worked_minutes && html`<button class="link" data-correct="${d.id}" data-name="${d.name}">Add missed clock-in</button>`}</td>`}</tr>`)}</tbody></table>` : html`<p class="none">No active doctors.</p>`}</div>
    <section class="stack"><h2>Time off</h2><div class="sheet scroll">${data.leave.length ? html`<table><thead><tr><th>Doctor</th><th>Dates</th><th>Reason</th><th>Status</th></tr></thead><tbody>${data.leave.map(l => html`<tr><td><strong>${l.doctor}</strong><small>${l.type}</small></td><td class="nowrap">${day(l.starts)}${l.ends !== l.starts && ` to ${day(l.ends)}`}</td><td>${l.reason}</td>
      <td>${l.status === 'pending' && admin ? html`<div class="row"><button class="button compact main" data-leave="${l.id}" data-to="approved">Approve</button><button class="button compact" data-leave="${l.id}" data-to="declined">Decline</button></div>` : tag(l.status)}</td></tr>`)}</tbody></table>` : html`<p class="none">No time-off requests.</p>`}</div></section>`);
  const refresh = async background => { try { data = await api('/attendance', { background }); draw(); } catch (e) { if (!background) toast(e.message, true); } };
  draw(); every(60, () => refresh(true));
  on(page, 'click', '[data-leave]', async b => {
    const r = await act(b, () => send('POST', `/leave/${b.dataset.leave}/decision`, { status: b.dataset.to }));
    if (r) toast(r.booked ? `Approved. ${plural(r.booked, 'patient is', 'patients are')} already booked on those days and must be moved.` : b.dataset.to === 'approved' ? 'Leave approved.' : 'Leave declined.', !!r.booked);
    refresh();
  });
  on(page, 'click', '[data-correct]', async b => {
    const saved = await dialog(html`<form><h2>Add today's attendance for ${b.dataset.name}</h2><p class="quiet">This is recorded in the activity log with your name.</p>${field('clockIn', 'Clocked in at', input('clockIn', 'type="time"'))}${field('clockOut', 'Clocked out at (optional)', input('clockOut', 'type="time"'), { hint: 'Leave empty if still on duty.' })}
      <div class="form-end"><button class="button" type="button" data-close>Go back</button><button class="button main">Save attendance</button></div></form>`, (d, close) => onSubmit($('form', d), async v => { await send('POST', `/attendance/${b.dataset.correct}/correct`, v); close(true); }));
    if (saved) { toast('Attendance saved.'); refresh(); }
  });
}

// ── Fees ──
export async function fees(page) {
  const { doctors } = await api('/doctors');
  const now = today(), [y, m] = now.split('-').map(Number), pad = n => String(n).padStart(2, '0'), q = Math.floor((m - 1) / 3) * 3 + 1;
  const last = (yr, mo) => new Date(Date.UTC(yr, mo, 0)).toISOString().slice(0, 10), monday = addDays(now, -((new Date(`${now}T00:00:00Z`).getUTCDay() + 6) % 7));
  const lm = m === 1 ? [y - 1, 12] : [y, m - 1], fy = m >= 4 ? y : y - 1;
  const RANGES = {
    day: ['Today', now, now, 'day'], week: ['This week', monday, addDays(monday, 6), 'day'], month: ['This month', `${y}-${pad(m)}-01`, last(y, m), 'day'], last: ['Last month', `${lm[0]}-${pad(lm[1])}-01`, last(...lm), 'day'],
    quarter: ['This quarter', `${y}-${pad(q)}-01`, last(y, q + 2), 'month'], year: [`Calendar year ${y}`, `${y}-01-01`, `${y}-12-31`, 'month'], fy: [`Financial year ${fy}-${String(fy + 1).slice(2)}`, `${fy}-04-01`, `${fy + 1}-03-31`, 'month'], all: ['All time', '', '', 'month'], custom: ['Choose dates', '', '', 'day'],
  };
  put(page, html`${head('Fees', 'Verified payments, counted on the day they were verified.', html`<a class="button main" data-export download>Download Excel report</a>`)}
    <form class="filters">${field('range', 'Period', select('range', Object.entries(RANGES).map(([k, r]) => [k, r[0]]), 'month'))}${field('from', 'From', input('from', 'type="date"', RANGES.month[1]))}${field('to', 'To', input('to', 'type="date"', RANGES.month[2]))}${field('doctor', 'Doctor', select('doctor', [['', 'All doctors'], ...doctors.map(d => [d.id, d.name])]))}</form><div class="stack" data-live></div>`);
  const form = $('form', page), live = $('[data-live]', page);
  const name = (key, group) => group === 'day' ? day(key).replace(/ \d{4}$/, '') : group === 'month' ? new Date(`${key}-01T00:00:00Z`).toLocaleDateString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : key;
  let latest = 0;
  const load = async () => {
    const custom = form.range.value === 'custom', [, from, to, preset] = RANGES[form.range.value], me = ++latest;
    for (const n of ['from', 'to']) $(`[data-field=${n}]`, form).hidden = !custom;
    const f = custom ? form.from.value : from, t = custom ? form.to.value : to, group = custom && f && t && Date.parse(t) - Date.parse(f) > 62 * 864e5 ? 'month' : custom && (!f || !t) ? 'month' : preset;
    const query = new URLSearchParams({ from: f, to: t, doctor: form.doctor.value, group });
    $('[data-export]', page).href = `/api/fees/export?${query}`;
    try {
      const r = await api(`/fees?${query}`);
      if (me !== latest) return;
      const most = Math.max(1, ...r.groups.map(g => g.total)), sum = k => r.groups.reduce((n, g) => n + g[k], 0);
      put(live, html`<div><p class="fee-total">${money(r.total)}</p><p class="quiet">from ${plural(r.count, 'verified payment')}${r.count ? `, ${money(Math.round(r.total / r.count))} on average` : ''}. ${money(r.lifetime)} since you started using ClinicDesk.</p></div>
        <dl class="dayline">${[['UPI', 'upi'], ['cash', 'cash'], ['card', 'card']].map(([l, k]) => html`<div><dt>${l}</dt><dd>${money(sum(k))}</dd></div>`)}</dl>
        ${r.groups.length > 1 && html`<section class="stack"><h2>By ${group}</h2><ul class="bars">${r.groups.map(g => html`<li><span>${name(g.key, group)}</span><progress max="${most}" value="${g.total}" aria-label="${name(g.key, group)}"></progress><strong class="number">${money(g.total)}</strong></li>`)}</ul></section>`}
        <section class="stack"><h2>Payments</h2><div class="sheet scroll">${r.transactions.length ? html`<table><thead><tr><th>Patient</th><th>Doctor</th><th>Verified</th><th>Paid by</th><th class="number">Amount</th></tr></thead><tbody>${r.transactions.map(x => html`<tr><td><strong>${x.patient}</strong><small>${x.code}</small></td><td>${x.doctor}</td><td class="nowrap">${day(x.date)}</td><td>${x.mode}<small>${x.upi_reference}</small></td><td class="number">${money(x.amount)}</td></tr>`)}</tbody></table>` : html`<p class="none">No verified payments in this period.</p>`}</div>
        ${r.count > r.transactions.length && html`<p class="quiet">Showing the latest ${r.transactions.length}. The Excel report has all ${r.count}.</p>`}</section>`);
    } catch (e) { if (me === latest) put(live, html`<p class="problem">${e.message}</p>`); }
  };
  form.addEventListener('submit', e => e.preventDefault()); form.addEventListener('change', load);
  await load();
}

// ── Doctors and staff ──
export async function team(page, { user }) {
  let doctors, staff;
  put(page, html`${head('Doctors and staff')}<div class="stack" data-live></div>`);
  const load = async () => {
    [{ doctors }, { staff }] = await Promise.all([api('/doctors'), api('/staff')]);
    const login = s => html`${s.username}<small>${s.must_change_password ? 'Has not chosen a password yet' : s.last_login_at ? `Last signed in ${moment(s.last_login_at)}` : 'Never signed in'}</small>`;
    put($('[data-live]', page), html`<section class="stack"><div class="row spread"><h2>Doctors</h2><button class="button main" data-doctor="">Add doctor</button></div><div class="sheet scroll">${doctors.length ? html`<table><thead><tr><th>Doctor</th><th>Fee</th><th>Sign-in</th><th>Status</th><th></th></tr></thead><tbody>
        ${doctors.map(d => { const s = staff.find(x => x.username === d.username); return html`<tr><td><strong>${d.name}</strong><small>${d.speciality}${d.phone && `, ${phone(d.phone)}`}</small></td><td>${money(d.fee)}</td><td>${s && login(s)}</td><td>${tag(d.active ? 'active' : 'inactive')}</td><td><div class="row"><button class="link" data-doctor="${d.id}">Edit</button>${s && html`<button class="link" data-reset="${s.id}" data-name="${d.name}">Reset password</button>`}</div></td></tr>`; })}</tbody></table>` : html`<p class="none">Add your first doctor to start booking appointments.</p>`}</div></section>
      <section class="stack"><div class="row spread"><h2>Reception and administrators</h2><button class="button" data-staff>Add staff account</button></div><div class="sheet scroll"><table><thead><tr><th>Name</th><th>Role</th><th>Sign-in</th><th>Status</th><th></th></tr></thead><tbody>
        ${staff.filter(s => s.role !== 'doctor').map(s => html`<tr><td><strong>${s.name}</strong></td><td>${s.role === 'receptionist' ? 'Reception' : 'Administrator'}</td><td>${login(s)}</td><td>${tag(s.active ? 'active' : 'inactive')}</td><td>${s.username !== user.username && html`<div class="row"><button class="link" data-reset="${s.id}" data-name="${s.name}">Reset password</button><button class="link ${s.active ? 'danger' : ''}" data-active="${s.id}" data-to="${!s.active}" data-name="${s.name}">${s.active ? 'Deactivate' : 'Activate'}</button></div>`}</td></tr>`)}</tbody></table></div></section>`);
  };
  await load();
  const usernameHint = 'Used to sign in. Adding your clinic name helps keep it unique, such as sunrise.meera.';
  on(page, 'click', '[data-doctor]', async b => {
    const d = doctors.find(x => x.id === b.dataset.doctor);
    const result = await dialog(html`<form><h2>${d ? 'Edit doctor' : 'Add doctor'}</h2>${field('name', 'Name', input('name', 'placeholder="Dr. Ananya Rao"', d?.name))}${field('speciality', 'Speciality', input('speciality', '', d?.speciality))}${field('fee', 'Consultation fee in rupees', input('fee', 'inputmode="decimal"', d?.fee ?? 500))}${field('phone', 'WhatsApp number (optional)', input('phone', 'type="tel"', d?.phone))}
      ${d ? html`<label class="tick"><input type="checkbox" name="active" ${d.active ? 'checked' : ''}><span>Active. Turning this off signs them out and removes them from booking. Past records stay.</span></label>` : field('username', 'Username', input('username', 'autocapitalize="none" spellcheck="false"'), { hint: usernameHint })}
      <div class="form-end"><button class="button" type="button" data-close>Go back</button><button class="button main">${d ? 'Save changes' : 'Add doctor'}</button></div></form>`,
      (el, close) => onSubmit($('form', el), async v => close(d ? await send('PUT', `/doctors/${d.id}`, { ...v, active: v.active === 'on' }) : await send('POST', '/doctors', v))));
    if (!result) return;
    if (result.password) await showPassword(result); else toast('Changes saved.');
    load();
  });
  on(page, 'click', '[data-staff]', async () => {
    const result = await dialog(html`<form><h2>Add staff account</h2>${field('name', 'Name', input('name'))}${field('role', 'Role', select('role', [['receptionist', 'Reception: bookings, queue and payments'], ['clinic_admin', 'Administrator: everything, including fees and staff']]))}${field('username', 'Username', input('username', 'autocapitalize="none" spellcheck="false"'), { hint: usernameHint })}
      <div class="form-end"><button class="button" type="button" data-close>Go back</button><button class="button main">Add account</button></div></form>`, (d, close) => onSubmit($('form', d), async v => close(await send('POST', '/staff', v))));
    if (result) { await showPassword(result); load(); }
  });
  on(page, 'click', '[data-reset]', async b => {
    if (!await confirm('Reset this password?', `${b.dataset.name} will be signed out everywhere and given a new temporary password.`, 'Reset password')) return;
    const r = await act(b, () => send('POST', `/staff/${b.dataset.reset}/reset-password`));
    if (r) { await showPassword(r); load(); }
  });
  on(page, 'click', '[data-active]', async b => {
    const activate = b.dataset.to === 'true';
    if (!activate && !await confirm('Deactivate this account?', `${b.dataset.name} will be signed out now and cannot sign in again until you activate the account.`, 'Deactivate')) return;
    if (await act(b, () => send('PATCH', `/staff/${b.dataset.active}`, { active: activate }), activate ? 'Account activated.' : 'Account deactivated.')) load();
  });
}

// ── Clinic details ──
export async function clinic(page) {
  const c = await api('/clinic');
  put(page, html`${head('Clinic details', 'Printed on consultation forms and used in WhatsApp messages.')}<form class="sheet sheet-pad"><div class="grid">${field('name', 'Clinic name', input('name', '', c.name), { size: 'half' })}${field('phone', 'Phone number', input('phone', 'type="tel"', c.phone), { size: 'half' })}${field('email', 'Email', input('email', 'type="email"', c.email), { size: 'half' })}${field('address', 'Address', input('address', '', c.address), { size: 'full' })}
    <label class="tick full"><input type="checkbox" name="clinical" ${c.reception_sees_clinical ? 'checked' : ''}><span><strong>Let reception read diagnosis and consultation notes</strong><br><span class="quiet">When off, reception sees only the treatment, medicines and follow-up date.</span></span></label></div><div class="form-end"><button class="button main">Save details</button></div></form>`);
  onSubmit($('form', page), async v => { await send('PUT', '/clinic', { name: v.name, phone: v.phone, email: v.email, address: v.address, reception_sees_clinical: v.clinical === 'on' }); toast('Clinic details saved.'); });
}

// ── Activity log ──
export const describe = a => ({ sign_in: 'Signed in', sign_in_failed: 'Failed sign-in', record_viewed: 'Opened a clinical record', record_saved: 'Saved a clinical record', record_completed: 'Completed a consultation', appointment_no_show: 'Marked a no-show', clinic_active: 'Clinic activated' }[a] ?? (a[0].toUpperCase() + a.slice(1)).replaceAll('_', ' '));
export const log = (entries, clinics) => html`<div class="sheet scroll">${entries.length ? html`<table><thead><tr><th>When</th><th>Who</th>${clinics && html`<th>Clinic</th>`}<th>What</th><th>Record</th><th>IP address</th></tr></thead><tbody>${entries.map(e => html`<tr><td class="nowrap">${moment(e.at)}</td><td>${e.username}</td>${clinics && html`<td>${e.clinic}</td>`}<td>${describe(e.action)}</td><td>${/^[0-9a-f-]{36}$/.test(e.target ?? '') ? '' : e.target}</td><td>${e.ip}</td></tr>`)}</tbody></table>` : html`<p class="none">Nothing recorded yet.</p>`}</div>`;
export async function activity(page) { put(page, html`${head('Activity log', 'The latest 200 actions. Entries cannot be changed or deleted.')}${log((await api('/audit')).entries)}`); }
