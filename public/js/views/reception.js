import { $, act, addDays, api, clock, confirm, day, dialog, field, head, html, input, minutes, moment, money, on, onSubmit, phone, plural, put, select, send, statusName, tag, toast, today, whatsapp } from '../ui.js';

const setStatus = (id, action) => send('POST', `/appointments/${id}/status`, { action });
const DONE = { start: 'Consultation started.', complete: 'Consultation completed.', no_show: 'Marked as a no-show.', cancel: 'Appointment cancelled.', reopen: 'Appointment reopened.' };
const PAYMENTS = [['pending', 'Pending'], ['paid', 'Paid, to verify'], ['verified', 'Verified']];
const MODES = ['UPI', 'Cash', 'Card', 'Pay later'];

// ── Today ──
export async function overview(page, { every }) {
  let data = await api('/overview');
  const lane = d => {
    const now = d.queue.find(a => a.status === 'consulting'), rest = d.queue.filter(a => a !== now);
    const duty = d.on_leave ? 'On leave' : d.on_duty ? 'On duty' : 'Off duty';
    return html`<section class="lane" aria-label="${d.name}"><div class="lane-head"><div><h2>${d.name}</h2><p>${d.speciality}</p></div><span class="duty ${d.on_duty ? 'on' : ''}">${duty}</span></div>
      ${now ? html`<div class="now"><span>In consultation</span><a class="who" href="#/appointments/${now.id}">${now.patient}</a>
          <p>Since ${clock(now.started_at)}, ${now.overrun_min > 0 ? `${minutes(now.overrun_min)} over time` : `about ${minutes(now.remaining_min)} left`}</p>
          <button class="button compact" data-act="complete" data-id="${now.id}">Complete</button></div>`
        : html`<div class="now empty">${rest.length ? 'Ready for the next patient' : 'No patients waiting'}</div>`}
      ${rest.map(a => html`<div class="line"><span class="pos">${a.position}</span><a class="who" href="#/appointments/${a.id}">${a.patient}</a>
        <span class="wait">${a.status === 'scheduled' ? clock(a.consult_time) : a.wait_min ? `${minutes(a.wait_min)} wait` : 'Next'}</span>
        <span class="what">${a.status === 'scheduled' ? 'Booked for a set time' : `Arrived ${clock(a.registered_time)}`}. ${a.reason.length > 70 ? `${a.reason.slice(0, 70)}…` : a.reason}</span>
        <span class="do">${a.can_start && html`<button class="button main compact" data-act="start" data-id="${a.id}">${a.status === 'scheduled' ? 'Call in early' : 'Start'}</button>`}
          <button class="link small" data-act="no_show" data-id="${a.id}" data-name="${a.patient}">No-show</button></span></div>`)}</section>`;
  };
  const draw = () => {
    const c = data.counts;
    put($('[data-live]', page), html`<dl class="dayline"><div><dt>waiting</dt><dd>${c.waiting}</dd></div><div><dt>in consultation</dt><dd>${c.consulting}</dd></div><div><dt>completed</dt><dd>${c.completed}</dd></div>
      ${c.noShow > 0 && html`<div><dt>no-show</dt><dd>${c.noShow}</dd></div>`}<div><dt>collected today</dt><dd>${money(data.collected)}</dd></div>
      ${data.to_verify > 0 && html`<div class="late"><dt>${data.to_verify === 1 ? 'payment' : 'payments'} to verify</dt><dd>${data.to_verify}</dd></div>`}</dl>
      ${data.doctors.length ? html`<div class="board">${data.doctors.map(lane)}</div>` : html`<div class="sheet none">No doctors yet. A clinic administrator can add them under Doctors and staff.</div>`}`);
  };
  put(page, html`${head('Today', new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' }), html`<a class="button main" href="#/book">New appointment</a>`)}<div class="stack" data-live></div>`);
  draw();
  const refresh = async background => { try { data = await api('/overview', { background }); draw(); } catch (e) { if (!background) toast(e.message, true); } };
  on(page, 'click', '[data-act]', async b => {
    const { act: action, id, name } = b.dataset;
    if (action === 'no_show' && !await confirm('Mark as a no-show?', `${name} will leave the queue. You can reopen the appointment if they arrive later.`, 'Mark no-show')) return;
    await act(b, () => setStatus(id, action), DONE[action]);
    refresh();
  });
  every(20, () => refresh(true));
}

// ── New appointment ──
export async function book(page, { guard }) {
  let { doctors } = await api('/doctors');
  const options = () => [['', 'Choose a doctor'], ...doctors.filter(d => d.active).map(d => [d.id, `${d.name}, ${d.speciality}${d.on_leave ? ' (on leave)' : ''}`, d.on_leave])];
  put(page, html`${head('New appointment', 'Register a walk-in, or someone who has called.')}
    <form class="sheet sheet-pad" autocomplete="off">
      <fieldset><legend>Patient</legend><div class="grid">
        <div class="field half suggest" data-field="patientName"><label for="patientName">Name</label>${input('patientName', 'autocapitalize="words" spellcheck="false" aria-describedby="found"')}<ul id="found" hidden></ul></div>
        ${field('phone', 'Phone number', input('phone', 'type="tel" inputmode="tel" placeholder="98765 43210"'), { size: 'half' })}
        ${field('age', 'Age (optional)', input('age', 'inputmode="numeric"'))}${field('height', 'Height in cm (optional)', input('height', 'inputmode="decimal"'))}${field('weight', 'Weight in kg (optional)', input('weight', 'inputmode="decimal"'))}
        ${field('bp', 'Blood pressure (optional)', input('bp', 'placeholder="120/80"'))}</div></fieldset>
      <fieldset><legend>Visit</legend><div class="grid">
        ${field('date', 'Date', input('date', `type="date" min="${today()}"`, today()))}${field('consultTime', 'Set time (optional)', input('consultTime', 'type="time"'), { hint: 'Leave empty to queue by arrival.' })}
        ${field('duration', 'Expected minutes', input('duration', 'type="number" min="1" max="180"', 5), { hint: 'Used to estimate waiting time.' })}
        ${field('doctorId', 'Doctor', select('doctorId', options()), { size: 'half' })}
        ${field('registeredTime', 'Arrival time (optional)', input('registeredTime', 'type="time"'), { size: 'half', hint: 'Only if copying from a paper register. Otherwise the current time is used.' })}
        ${field('reason', 'Reason for visit', html`<textarea class="input" id="reason" name="reason" rows="3"></textarea>`, { size: 'full', hint: 'In the patient\'s own words. The doctor adds the diagnosis.' })}</div></fieldset>
      <fieldset><legend>Payment</legend><div class="grid">${paymentFields({ amount: '', mode: 'Cash', status: 'pending' })}</div></fieldset>
      <div class="form-end"><a class="button" href="#/today">Cancel</a><button class="button main">Create appointment</button></div></form>`);
  const form = $('form', page), found = $('#found', page);
  wirePayment(form);
  let dirty = false, timer, matches = [];
  form.addEventListener('input', () => { dirty = true; });
  const leave = () => !dirty || window.confirm('Leave without saving this appointment?');
  leave.dirty = () => dirty; guard(leave);
  form.patientName.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      try { matches = (await api(`/patients?q=${encodeURIComponent(form.patientName.value)}`)).patients; } catch { matches = []; }
      found.hidden = !matches.length;
      put(found, matches.map((p, i) => html`<li><button type="button" data-pick="${i}"><strong>${p.name}</strong> <span class="quiet">${phone(p.phone)}${p.last_visit && `, last here ${day(p.last_visit)}`}</span></button></li>`));
    }, 250);
  });
  on(found, 'click', '[data-pick]', b => { const p = matches[b.dataset.pick]; form.patientName.value = p.name; form.phone.value = p.phone; form.age.value = p.age ?? ''; form.height.value = p.height_cm ?? ''; found.hidden = true; form.weight.focus(); });
  form.addEventListener('focusin', e => { if (!e.target.closest('.suggest')) found.hidden = true; });
  form.addEventListener('keydown', e => { if (e.key === 'Escape') found.hidden = true; });
  form.date.addEventListener('change', async () => { try { ({ doctors } = await api(`/doctors?date=${form.date.value}`)); const keep = form.doctorId.value; form.doctorId.replaceChildren(...$('select', put(document.createElement('div'), select('x', options(), keep))).children); } catch { /* the server checks leave again on save */ } });
  form.doctorId.addEventListener('change', () => { const d = doctors.find(x => x.id === form.doctorId.value); if (d) form.amount.value = d.fee; });
  onSubmit(form, async v => { const { id } = await send('POST', '/appointments', { ...v, amount: v.amount || 0 }); dirty = false; toast('Appointment created.'); location.hash = `#/appointments/${id}`; });
  form.patientName.focus();
}
const paymentFields = p => html`${field('amount', 'Fee in rupees', input('amount', 'inputmode="decimal"', p.amount))}${field('mode', 'Paying by', select('mode', MODES, p.mode))}${field('status', 'Payment', select('status', PAYMENTS, p.status))}
  ${field('upiReference', 'UPI reference', input('upiReference', '', p.upi_reference ?? ''), { size: 'full', hint: 'Check the clinic\'s UPI app or bank statement before marking a payment verified.' })}`;
function wirePayment(form) {
  const sync = () => { $('[data-field=upiReference]', form).hidden = form.mode.value !== 'UPI'; if (form.mode.value === 'Pay later') form.elements.status.value = 'pending'; form.elements.status.disabled = form.mode.value === 'Pay later'; };
  form.addEventListener('change', sync); form.addEventListener('formdata', e => { if (form.elements.status.disabled) e.formData.set('status', 'pending'); }); sync();
}

// ── Appointments ──
export async function appointments(page) {
  const { doctors } = await api('/doctors');
  let pageNo = 0;
  put(page, html`${head('Appointments', null, html`<a class="button main" href="#/book">New appointment</a>`)}
    <form class="filters">${field('search', 'Search', input('search', 'type="search" placeholder="Name, phone or appointment ID"'), { size: 'wide' })}${field('from', 'From', input('from', 'type="date"', today()))}${field('to', 'To', input('to', 'type="date"', addDays(today(), 30)))}
      ${field('doctor', 'Doctor', select('doctor', [['', 'All doctors'], ...doctors.map(d => [d.id, d.name])]))}${field('status', 'Status', select('status', [['', 'Any status'], ...['waiting', 'scheduled', 'consulting', 'completed', 'no_show', 'cancelled', 'unmarked'].map(s => [s, statusName(s)])]))}</form><div class="sheet" data-list></div>`);
  const form = $('form', page), list = $('[data-list]', page);
  let latest = 0;
  const load = async () => {
    const mine = ++latest;
    try {
      const r = await api(`/appointments?${new URLSearchParams({ ...Object.fromEntries(new FormData(form)), page: pageNo })}`);
      if (mine !== latest) return;
      put(list, r.appointments.length ? html`<div class="scroll"><table><thead><tr><th>Patient</th><th>Doctor</th><th>Date</th><th>Reason</th><th>Payment</th><th>Status</th></tr></thead><tbody>
        ${r.appointments.map(a => html`<tr><td><a href="#/appointments/${a.id}"><strong>${a.patient}</strong></a><small>${phone(a.phone)}</small></td><td>${a.doctor}<small>${a.speciality}</small></td>
          <td class="nowrap">${day(a.date)}<small>${clock(a.consult_time ?? a.registered_time)}</small></td><td>${a.reason}</td><td class="nowrap">${money(a.amount)} ${tag(a.payment_status)}<small>${a.payment_mode}</small></td><td>${tag(a.status)}</td></tr>`)}</tbody></table></div>
        ${(pageNo > 0 || r.more) && html`<div class="row sheet-pad"><button class="button compact" data-go="-1" ${pageNo ? '' : 'disabled'}>Previous 50</button><button class="button compact" data-go="1" ${r.more ? '' : 'disabled'}>Next 50</button></div>`}`
        : html`<p class="none">No appointments match. Try a wider date range or clear the search.</p>`);
    } catch (e) { toast(e.message, true); }
  };
  let timer;
  form.addEventListener('submit', e => e.preventDefault());
  form.addEventListener('input', () => { clearTimeout(timer); pageNo = 0; timer = setTimeout(load, 250); });
  on(list, 'click', '[data-go]', b => { pageNo += Number(b.dataset.go); load(); });
  put(list, html`<p class="none">Loading…</p>`);
  await load();
}

export const medicineList = items => items?.length ? items.map(m => [m.name, m.dose, m.frequency].filter(Boolean).join(', ')).join('\n') : '';

// ── One appointment ──
export async function appointment(page, { id, user }) {
  const [a, clinic] = await Promise.all([api(`/appointments/${id}`), api('/clinic')]);
  const again = () => appointment(page = replace(page), { id, user });
  const when = `${day(a.date)}${a.consult_time ? ` at ${clock(a.consult_time)}` : ''}`;
  const fact = (label, value, full) => value || value === 0 ? html`<div class="${full ? 'full' : ''}"><dt>${label}</dt><dd>${value}</dd></div>` : '';
  const seesAll = user.role === 'clinic_admin' || clinic.reception_sees_clinical;
  const details = html`${fact('Appointment ID', a.code)}${fact('Phone', phone(a.phone))}${fact('Doctor', `${a.doctor}, ${a.speciality}`)}${fact('Date', when)}${fact('Registered', clock(a.registered_time))}
    ${fact('Age', a.age)}${fact('Height', a.height_cm && `${a.height_cm} cm`)}${fact('Weight', a.weight_kg && `${a.weight_kg} kg`)}${fact('Blood pressure', a.bp)}${fact('Reason for visit', a.reason, true)}`;
  const clinical = html`${seesAll && html`${fact('Diagnosis', a.diagnosis, true)}${fact('Notes', a.notes, true)}`}${fact('Treatment', a.treatment, true)}${fact('Medicines', medicineList(a.medicines), true)}${fact('Follow-up', day(a.follow_up_date))}`;
  const locked = a.payment_status === 'verified' && user.role !== 'clinic_admin';
  const actions = { waiting: ['start', 'no_show', 'cancel'], scheduled: ['start', 'no_show', 'cancel'], consulting: ['complete'], unmarked: ['no_show', 'cancel'], no_show: ['reopen'], cancelled: ['reopen'], completed: [] }[a.status].filter(x => x !== 'start' || a.date === today());
  const label = { start: 'Start consultation', complete: 'Complete', no_show: 'No-show', cancel: 'Cancel appointment', reopen: 'Reopen' };
  put(page, html`<header class="page-head"><div><h1>${a.patient}</h1><p>${tag(a.status)}</p></div><div class="tools row">${actions.map(x => html`<button class="button ${x === 'start' || x === 'complete' ? 'main' : ''}" data-status="${x}">${label[x]}</button>`)}<button class="button" data-print>Print</button><div class="bell-wrap" data-bell></div></div></header>
    <div class="split"><div class="stack"><section class="sheet sheet-pad"><dl class="facts">${details}</dl></section>
      ${a.has_record ? html`<section class="sheet sheet-pad stack"><h2>From the doctor</h2><dl class="facts">${clinical}</dl>${!seesAll && html`<p class="quiet small">Diagnosis and notes are visible to the doctor and clinic administrator.</p>`}</section>` : ''}</div>
      <div class="stack"><section class="sheet sheet-pad"><h2>Payment</h2><p class="row"><strong class="fee-total">${money(a.amount)}</strong></p><p class="row">${tag(a.payment_status)} ${a.payment_mode}</p>
        ${a.upi_reference && html`<p class="quiet small">Reference ${a.upi_reference}</p>`}${a.verified_at && html`<p class="quiet small">Verified by ${a.verified_by}, ${moment(a.verified_at)}</p>`}
        ${locked ? html`<p class="quiet small">Only a clinic administrator can change a verified payment.</p>` : html`<button class="link" data-pay>Update payment</button>`}</section>
      <section class="sheet sheet-pad"><h2>WhatsApp</h2><p class="quiet small">Opens WhatsApp with the message written. You press send.</p>
        <div class="row"><a class="link" target="_blank" rel="noopener" href="${whatsapp(a.phone, `Hello ${a.patient}, your appointment at ${clinic.name} with ${a.doctor} is on ${when}. Your appointment ID is ${a.code}.`)}">Message patient</a>
        ${a.doctor_phone && html`<a class="link" target="_blank" rel="noopener" href="${whatsapp(a.doctor_phone, `New appointment at ${clinic.name}: ${when}, ID ${a.code}. Details are in ClinicDesk.`)}">Message doctor</a>`}</div></section></div></div>`);
  on(page, 'click', '[data-status]', async b => {
    const action = b.dataset.status;
    if (action === 'cancel' && !await confirm('Cancel this appointment?', 'It stays in the records and can be reopened.', 'Cancel appointment')) return;
    if (await act(b, () => setStatus(id, action), DONE[action])) again();
  });
  on(page, 'click', '[data-pay]', async () => {
    const saved = await dialog(html`<form><h2>Update payment</h2>${paymentFields({ ...a, mode: a.payment_mode, status: a.payment_status })}<div class="form-end"><button class="button" type="button" data-close>Go back</button><button class="button main">Save payment</button></div></form>`,
      (d, close) => { const f = $('form', d); wirePayment(f); onSubmit(f, async v => { await send('PUT', `/appointments/${id}/payment`, v); close(true); }); });
    if (saved) { toast('Payment saved.'); again(); }
  });
  on(page, 'click', '[data-print]', () => {
    put($('#print'), html`<header><h1>${clinic.name}</h1><p>${[clinic.address, phone(clinic.phone), clinic.email].filter(Boolean).join(', ')}</p></header><h2>${a.has_record ? 'Consultation summary' : 'Consultation form'}: ${a.patient}</h2>
      <dl class="facts">${details}${fact('Fee', `${money(a.amount)}, ${a.payment_mode}, ${statusName(a.payment_status).toLowerCase()}`)}</dl>${a.has_record ? html`<dl class="facts">${clinical}</dl>` : html`<div class="writing">Doctor's notes and prescription</div>`}<p class="sign">Doctor's signature: ______________________</p>`);
    window.print();
  });
}
function replace(page) { const fresh = document.createElement('div'); page.replaceWith(fresh); return fresh; }

// ── Follow-ups ──
export async function followUps(page) {
  let { followUps: items, today: now } = await api('/follow-ups');
  const { name } = await api('/clinic');
  let open = true;
  put(page, html`${head('Follow-ups', 'Patients a doctor has asked to see again.')}<div class="stack"><dl class="dayline" data-sum></dl><label class="tick"><input type="checkbox" data-open checked>Hide completed</label><div class="sheet" data-list></div></div>`);
  const draw = () => {
    const live = items.filter(f => f.status !== 'completed'), n = fn => live.filter(fn).length;
    put($('[data-sum]', page), html`<div class="${n(f => f.due < now) ? 'late' : ''}"><dt>overdue</dt><dd>${n(f => f.due < now)}</dd></div><div><dt>due today</dt><dd>${n(f => f.due === now)}</dd></div><div><dt>in the next 7 days</dt><dd>${n(f => f.due > now && f.due <= addDays(now, 7))}</dd></div>`);
    const shown = open ? live : items;
    put($('[data-list]', page), shown.length ? html`<div class="scroll"><table><thead><tr><th>Patient</th><th>Doctor</th><th>Due</th><th>Last visit</th><th>Status</th><th></th></tr></thead><tbody>${shown.map(f => html`<tr><td><a href="#/appointments/${f.id}"><strong>${f.patient}</strong></a><small>${phone(f.phone)}</small></td><td>${f.doctor}</td>
      <td class="nowrap">${day(f.due)} ${f.due < now && f.status !== 'completed' && html`<span class="tag bad">Overdue</span>`}</td><td class="nowrap">${day(f.last_visit)}</td>
      <td>${select(`s-${f.id}`, [['pending', 'Pending'], ['contacted', 'Contacted'], ['booked', 'Appointment booked'], ['completed', 'Completed']], f.status, `data-set="${f.id}" aria-label="Follow-up status"`)}</td>
      <td class="nowrap"><a class="link" target="_blank" rel="noopener" href="${whatsapp(f.phone, `Hello ${f.patient}, this is a reminder from ${name}. ${f.doctor} recommended a follow-up on ${day(f.due)}. Please reply or call us to choose a time.`)}">WhatsApp reminder</a></td></tr>`)}</tbody></table></div>`
      : html`<p class="none">No follow-ups to chase. They appear when a doctor sets a follow-up date.</p>`);
  };
  draw();
  $('[data-open]', page).addEventListener('change', e => { open = e.target.checked; draw(); });
  on(page, 'change', '[data-set]', async s => { const f = items.find(x => x.id === s.dataset.set); if (await act(s, () => send('PATCH', `/follow-ups/${f.id}`, { status: s.value }), 'Follow-up updated.')) f.status = s.value; draw(); });
}
