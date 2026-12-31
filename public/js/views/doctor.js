import { $, $$, act, addDays, api, clock, day, field, head, html, input, moment, on, onSubmit, put, select, send, tag, toast, today } from '../ui.js';
import { medicineList } from './reception.js';

const WEEK = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

export async function mine(page, { every, user }) {
  let when = 'now', data = await api('/doctor/appointments');
  put(page, html`${head('My patients', user.name)}<div class="stack"><div class="row" role="group" aria-label="Show"><button class="button compact" data-when="now" aria-pressed="true">Today and upcoming</button><button class="button compact" data-when="past" aria-pressed="false">Earlier visits</button></div><div class="stack" data-live></div></div>`);
  const line = a => html`<div class="line"><span class="pos"></span><a class="who" href="#/patients/${a.id}">${a.patient}</a><span class="wait">${tag(a.status)}</span><span class="what">${a.consult_time ? `Booked for ${clock(a.consult_time)}` : `Arrived ${clock(a.registered_time)}`}. ${a.reason}</span>
    <span class="do"><a class="button compact ${a.status === 'waiting' ? 'main' : ''}" href="#/patients/${a.id}">${a.has_record ? 'Open record' : 'See patient'}</a></span></div>`;
  const draw = () => {
    const now = data.appointments.find(a => a.status === 'consulting'), days = Map.groupBy ? Map.groupBy(data.appointments, a => a.date) : data.appointments.reduce((m, a) => m.set(a.date, [...(m.get(a.date) ?? []), a]), new Map());
    put($('[data-live]', page), html`${now && html`<section class="lane"><div class="now"><span>In consultation since ${clock(now.started_at)}</span><a class="who" href="#/patients/${now.id}">${now.patient}</a><p>${now.reason}</p><a class="button compact" href="#/patients/${now.id}">Write the record</a></div></section>`}
      ${[...days].map(([d, list]) => html`<section class="lane"><div class="lane-head"><h2>${d === today() ? 'Today' : day(d)}</h2></div>${list.filter(a => a !== now).map(line)}${list.length === 1 && list[0] === now && html`<p class="nobody">Nobody else is waiting.</p>`}</section>`)}
      ${!data.appointments.length && html`<div class="sheet none">${when === 'now' ? 'No patients booked with you. New appointments appear here by themselves.' : 'No earlier visits.'}</div>`}`);
  };
  const load = async background => { try { data = await api(`/doctor/appointments${when === 'past' ? '?when=past' : ''}`, { background }); draw(); } catch (e) { if (!background) toast(e.message, true); } };
  draw(); every(20, () => load(true));
  on(page, 'click', '[data-when]', b => { when = b.dataset.when; $$('[data-when]', page).forEach(x => x.setAttribute('aria-pressed', x === b)); load(); });
}

export async function record(page, { id, guard }) {
  const a = await api(`/doctor/appointments/${id}`);
  let version = a.version, dirty = false;
  const editable = a.date <= today() && !['no_show', 'cancelled'].includes(a.status);
  const vitals = [a.age != null && `${a.age} years`, a.height_cm && `${a.height_cm} cm`, a.weight_kg && `${a.weight_kg} kg`, a.bp && `BP ${a.bp}`].filter(Boolean).join(', ');
  const med = (m = {}) => html`<div class="med"><input class="input" data-name aria-label="Medicine name" placeholder="Medicine and strength" value="${m.name}"><input class="input" data-dose aria-label="Dose" placeholder="Dose" value="${m.dose}">
    <select class="input" data-frequency aria-label="How often"><option value="">How often</option>${[...new Set([...a.frequency_options, ...(m.frequency ? [m.frequency] : [])])].map(o => html`<option ${o === m.frequency ? 'selected' : ''}>${o}</option>`)}</select><button class="link danger" type="button" data-remove>Remove</button></div>`;
  const area = (name, label, value, rows) => field(name, label, html`<textarea class="input" id="${name}" name="${name}" rows="${rows}">${value}</textarea>`);
  put(page, html`${head(a.patient, vitals || 'No vitals recorded', html`${tag(a.status)}${['waiting', 'scheduled'].includes(a.status) && a.date === today() && html`<button class="button main" data-start>Start consultation</button>`}`)}
    <div class="split"><form class="sheet sheet-pad stack"><div><h2>Reason for visit</h2><p>${a.reason}</p></div>
      ${editable ? html`${area('diagnosis', 'Diagnosis', a.diagnosis, 2)}${area('notes', 'Consultation notes', a.notes, 5)}${area('treatment', 'Treatment', a.treatment, 3)}
      ${a.medicines_enabled && html`<div class="field"><span class="label">Medicines</span><div data-meds>${(a.medicines?.length ? a.medicines : [{}]).map(med)}</div><div><button class="button compact" type="button" data-add>Add medicine</button></div></div>`}
      ${field('followUpDate', 'Follow-up date (optional)', input('followUpDate', `type="date" min="${addDays(a.date, 1)}"`, a.follow_up_date ?? ''), { hint: 'Reception is reminded to contact the patient.' })}
      <div class="form-end"><button class="button" value="save">Save</button>${a.status !== 'completed' && html`<button class="button main" value="complete">Save and complete</button>`}</div>`
      : html`<p class="quiet">${a.date > today() ? `You can write the record on the day of the visit, ${day(a.date)}.` : 'This appointment was marked as not attended. Reception can reopen it.'}</p>`}</form>
      <aside class="sheet sheet-pad"><h2>Earlier visits</h2>${a.history.length ? a.history.map(h => html`<div class="visit"><strong>${day(h.date)}</strong>, ${h.doctor}<p>${h.diagnosis || h.reason}</p>${h.treatment && html`<p class="quiet">${h.treatment}</p>`}${h.medicines?.length > 0 && html`<p class="quiet">${medicineList(h.medicines)}</p>`}</div>`) : html`<p class="quiet">None at this clinic.</p>`}</aside></div>`);
  const form = $('form', page), leave = () => !dirty || window.confirm('Leave without saving this record?');
  leave.dirty = () => dirty; guard(leave);
  form.addEventListener('input', () => { dirty = true; });
  on(page, 'click', '[data-add]', () => { $('[data-meds]', page).insertAdjacentHTML('beforeend', med().toString()); $$('[data-name]', page).at(-1).focus(); });
  on(page, 'click', '[data-remove]', b => { b.closest('.med').remove(); dirty = true; });
  on(page, 'click', '[data-start]', async b => { if (await act(b, () => send('POST', `/appointments/${id}/status`, { action: 'start' }), 'Consultation started.')) { b.previousElementSibling?.replaceWith($('span', put(document.createElement('div'), tag('consulting')))); b.remove(); } });
  form.addEventListener('submit', e => { form.dataset.mode = e.submitter?.value; }, true);
  onSubmit(form, async v => {
    const complete = form.dataset.mode === 'complete';
    const medicines = a.medicines_enabled ? $$('.med', form).map(r => ({ name: $('[data-name]', r).value.trim(), dose: $('[data-dose]', r).value.trim(), frequency: $('[data-frequency]', r).value })).filter(m => m.name || m.dose || m.frequency) : undefined;
    if (medicines?.some(m => !m.name)) throw Object.assign(new Error('Add a name for each medicine, or remove the row.'), { status: 422 });
    ({ version } = await send('PUT', `/doctor/appointments/${id}/record`, { diagnosis: v.diagnosis, notes: v.notes, treatment: v.treatment, medicines, followUpDate: v.followUpDate, version, complete }));
    dirty = false; toast(complete ? 'Consultation completed.' : 'Record saved.');
    if (complete) location.hash = '#/patients';
  });
}

export async function availability(page) {
  const a = await api('/doctor/availability'), onDuty = a.shift && !a.shift.clock_out;
  const reload = () => { const fresh = document.createElement('div'); page.replaceWith(fresh); return availability(fresh); };
  put(page, html`${head('Hours and leave')}<div class="stack"><section class="lane"><div class="now ${onDuty ? '' : 'empty'}"><span>${onDuty ? `Since ${moment(a.shift.clock_in)}` : a.shift ? `Last clocked out ${moment(a.shift.clock_out)}` : 'Clock in when you arrive'}</span><strong class="who">${onDuty ? 'On duty' : 'Off duty'}</strong><button class="button" data-clock="${onDuty ? 'out' : 'in'}">Clock ${onDuty ? 'out' : 'in'}</button></div></section>
    <form class="sheet sheet-pad" data-hours><h2>Usual weekly hours</h2><p class="quiet">Unticked days are your regular days off.</p>${WEEK.slice(1).map((name, i) => { const h = a.hours.find(x => x.weekday === i + 1); return html`<div class="day"><label class="tick"><input type="checkbox" data-day="${i + 1}" ${h ? 'checked' : ''}>${name}</label><input class="input" type="time" aria-label="${name} start" value="${h?.starts ?? '09:00'}" ${h ? '' : 'disabled'}><span>to</span><input class="input" type="time" aria-label="${name} end" value="${h?.ends ?? '17:00'}" ${h ? '' : 'disabled'}></div>`; })}<div class="form-end"><button class="button main">Save hours</button></div></form>
    <form class="sheet sheet-pad stack" data-leave><h2>Ask for time off</h2><div class="grid">${field('type', 'Type', select('type', ['Leave', 'Holiday', 'Personal day', 'Training / conference']))}${field('starts', 'From', input('starts', `type="date" min="${today()}"`))}${field('ends', 'To', input('ends', `type="date" min="${today()}"`))}${field('reason', 'Note for the administrator (optional)', input('reason'), { size: 'full' })}</div><div class="form-end"><button class="button main">Send request</button></div></form>
    ${a.leave.length > 0 && html`<div class="sheet scroll"><table><thead><tr><th>Type</th><th>Dates</th><th>Note</th><th>Status</th></tr></thead><tbody>${a.leave.map(l => html`<tr><td>${l.type}</td><td class="nowrap">${day(l.starts)}${l.ends !== l.starts && ` to ${day(l.ends)}`}</td><td>${l.reason}</td><td>${tag(l.status)}</td></tr>`)}</tbody></table></div>`}</div>`);
  on(page, 'click', '[data-clock]', async b => { await act(b, () => send('POST', '/doctor/clock', { to: b.dataset.clock }), `Clocked ${b.dataset.clock}.`); reload(); });
  on(page, 'change', '[data-day]', t => $$('[type=time]', t.closest('.day')).forEach(i => { i.disabled = !t.checked; }));
  onSubmit($('[data-hours]', page), async () => {
    const hours = $$('.day', page).filter(r => $('[data-day]', r).checked).map(r => { const [s, e] = $$('[type=time]', r); return { weekday: Number($('[data-day]', r).dataset.day), starts: s.value, ends: e.value }; });
    await send('PUT', '/doctor/hours', { hours }); toast('Weekly hours saved.');
  });
  onSubmit($('[data-leave]', page), async v => { await send('POST', '/doctor/leave', v); toast('Request sent.'); reload(); });
}

export async function doctorSettings(page) {
  const s = await api('/doctor/settings');
  put(page, html`${head('Settings')}<form class="sheet sheet-pad stack"><label class="tick"><input type="checkbox" name="on" ${s.medicines_enabled ? 'checked' : ''}><span><strong>Show the medicines list when writing a record</strong><br><span class="quiet">Turn off if you prefer to write prescriptions as free text.</span></span></label>
    ${field('frequencyOptions', 'Dosage choices', html`<textarea class="input" id="frequencyOptions" name="frequencyOptions" rows="6">${s.frequency_options.join('\n')}</textarea>`, { hint: 'One on each line.' })}<div class="form-end"><button class="button main">Save settings</button></div></form>`);
  onSubmit($('form', page), async v => { await send('PUT', '/doctor/settings', { medicinesEnabled: v.on === 'on', frequencyOptions: v.frequencyOptions.split('\n').map(x => x.trim()).filter(Boolean) }); toast('Settings saved.'); });
}
