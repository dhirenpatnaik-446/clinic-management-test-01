import { $, api, day, dialog, field, html, icon, input, moment, on, onSubmit, put, send, settings, toast } from './ui.js';
import { appointment, appointments, book, followUps, overview } from './views/reception.js';
import { activity, attendance, clinic, fees, team } from './views/admin.js';
import { availability, doctorSettings, mine, record } from './views/doctor.js';
import { clinics, platformActivity } from './views/platform.js';

const FRONT = [['today', 'Today', 'queue', overview], ['book', 'New appointment', 'plus', book], ['appointments', 'Appointments', 'book', appointments], ['follow-ups', 'Follow-ups', 'repeat', followUps], ['attendance', 'Doctor attendance', 'clock', attendance]];
const MENU = {
  receptionist: FRONT,
  clinic_admin: [...FRONT, ['fees', 'Fees', 'rupee', fees], ['team', 'Doctors and staff', 'people', team], ['clinic', 'Clinic details', 'gear', clinic], ['activity', 'Activity log', 'shield', activity]],
  doctor: [['patients', 'My patients', 'queue', mine], ['availability', 'Hours and leave', 'clock', availability], ['settings', 'Settings', 'gear', doctorSettings]],
  superadmin: [['clinics', 'Clinics', 'clinic', clinics], ['activity', 'Activity log', 'shield', platformActivity]],
};
const DETAIL = { receptionist: { appointments: appointment }, clinic_admin: { appointments: appointment }, doctor: { patients: record } };
const ROLE = { receptionist: 'Reception', clinic_admin: 'Clinic administrator', doctor: 'Doctor', superadmin: 'Super Admin' };

const root = $('#app');
let user = null, timers = [], leaving = null;
const every = (seconds, fn) => timers.push(setInterval(() => { if (!document.hidden && !$('dialog[open]')) fn(); }, seconds * 1000));

function signIn(message) {
  user = null; stop();
  document.title = 'Sign in – ClinicDesk';
  put(root, html`<main class="signin"><div class="signin-box"><div class="brand"><img src="/icon.svg" alt="">ClinicDesk</div>
    <form><h1>Sign in</h1>${message && html`<p class="problem" role="status">${message}</p>`}
      ${field('username', 'Username', input('username', 'autocomplete="username" autocapitalize="none" spellcheck="false" required'))}
      ${field('password', 'Password', input('password', 'type="password" autocomplete="current-password" required'))}
      <label class="tick"><input type="checkbox" data-show>Show password</label>
      <button class="button main">Sign in</button></form>
    <p class="foot">Forgotten your password? Your clinic administrator can reset it.</p></div></main>`);
  $('[data-show]').addEventListener('change', e => { $('#password').type = e.target.checked ? 'text' : 'password'; });
  $('#username').focus();
  onSubmit($('form'), async v => start(await send('POST', '/auth/login', v)));
}
function newPassword() {
  document.title = 'Choose a password – ClinicDesk';
  put(root, html`<main class="signin"><div class="signin-box"><div class="brand"><img src="/icon.svg" alt="">ClinicDesk</div><form>
    <h1>Choose your password</h1><p class="quiet">You signed in with a temporary password. Replace it with one only you know.</p>${passwordFields()}
    <button class="button main">Save password</button></form></div></main>`);
  $('#current').focus();
  onSubmit($('form'), savePassword(start));
}
const passwordFields = () => html`${field('current', 'Current password', input('current', 'type="password" autocomplete="current-password"'))}
  ${field('next', 'New password', input('next', 'type="password" autocomplete="new-password"'), { hint: 'At least 10 characters. Three unrelated words work well.' })}
  ${field('again', 'New password again', input('again', 'type="password" autocomplete="new-password"'))}`;
const savePassword = done => async v => {
  if (v.next !== v.again) throw Object.assign(new Error('The two passwords do not match.'), { status: 422, fields: { again: 'This does not match the new password.' } });
  done(await send('POST', '/auth/password', { current: v.current, next: v.next }));
};

function start(session) {
  user = session;
  settings.timezone = user.timezone ?? 'Asia/Kolkata';
  if (user.mustChangePassword) return newPassword();
  put(root, html`<div class="frame"><aside class="side"><div class="brand"><img src="/icon.svg" alt="">ClinicDesk</div><p class="clinic">${user.clinicName ?? 'Platform'}</p>
    <nav aria-label="Main">${MENU[user.role].map(([path, label, pic]) => html`<a href="#/${path}">${icon(pic)}${label}</a>`)}</nav>
    <div class="me"><div><strong>${user.name}</strong><span>${ROLE[user.role]}</span></div><button class="link" data-password>Change password</button><button class="link" data-out>Sign out</button></div>
    </aside><main class="page" id="page" tabindex="-1"></main></div>`);
  $('[data-out]').addEventListener('click', async () => {
    if (leaving && !leaving()) return;
    leaving = null;
    try { await send('POST', '/auth/logout'); } catch (e) { return toast(e.message, true); }   // never pretend to be signed out
    location.hash = ''; signIn();
  });
  $('[data-password]').addEventListener('click', () => dialog(html`<form><h2>Change password</h2><p class="quiet">Any other device you are signed in on will be signed out.</p>${passwordFields()}
    <div class="form-end"><button class="button" type="button" data-close>Go back</button><button class="button main">Save password</button></div></form>`,
    (d, close) => onSubmit($('form', d), savePassword(() => { close(); toast('Password changed.'); }))));
  route();
}

function stop() { timers.forEach(clearInterval); timers = []; }
let current = '';
async function route() {
  if (!user || user.mustChangePassword) return;
  if (leaving && !leaving()) { history.replaceState(null, '', current); return; }
  leaving = null; stop(); current = location.hash;
  const [path, id] = location.hash.replace(/^#\//, '').split('?')[0].split('/');
  const item = MENU[user.role].find(m => m[0] === path) ?? MENU[user.role][0];
  const render = id && DETAIL[user.role]?.[item[0]] || item[3];
  document.title = `${item[1]} – ClinicDesk`;
  for (const a of root.querySelectorAll('nav a')) a.toggleAttribute('aria-current', false), a.hash === `#/${item[0]}` && a.setAttribute('aria-current', 'page');
  const page = document.createElement('div');          // a fresh element each time drops the old page's listeners
  put(page, html`<p class="loading">Loading…</p>`);
  $('#page').replaceChildren(page);
  window.scrollTo(0, 0);
  try {
    await render(page, { id, user, every: (s, fn) => page.isConnected && every(s, fn), guard: fn => { if (page.isConnected) leaving = fn; }, params: new URLSearchParams(location.hash.split('?')[1]) });
    if (page.isConnected && ['receptionist', 'clinic_admin'].includes(user.role)) bell(page);
  } catch (e) {
    if (e.status === 401) return;
    if (!e.status && !e.offline) console.error(e);
    put(page, html`<div class="stack"><h1>This page did not load</h1><p>${e.message}</p><div><button class="button main" data-retry>Try again</button></div></div>`);
    $('[data-retry]', page).addEventListener('click', route);
  }
}

function bell(page) {
  const wrap = $('[data-bell]', page);
  if (!wrap) return;
  let items = [], open = false;
  const draw = () => {
    const unread = items.filter(n => !n.read).length;
    put(wrap, html`<button class="button bell" aria-expanded="${open}" aria-label="Notifications, ${unread} unread" data-toggle>${icon('bell')}${unread > 0 && html`<b>${unread > 99 ? '99+' : unread}</b>`}</button>
      ${open && html`<section class="notes" aria-label="Notifications"><header class="row spread"><h2>Notifications</h2>${unread > 0 && html`<button class="link" data-all>Mark all read</button>`}</header>
      ${items.length ? items.map(n => html`<article class="note ${n.read ? '' : 'unread'}"><strong>${n.title}</strong><p>${n.message}</p><div class="row spread small"><span class="quiet">${moment(n.created_at)}</span>
        <span class="row"><button class="link" data-read="${n.id}">${n.read ? 'Mark unread' : 'Mark read'}</button>
        <select class="input" data-remind="${n.id}" aria-label="Remind me later"><option value="">Remind me</option><option value="30">In 30 min</option><option value="60">In 1 hour</option><option value="240">In 4 hours</option><option value="1440">Tomorrow</option></select></span></div></article>`)
        : html`<p class="none">Nothing new. Leave requests and follow-up reminders appear here.</p>`}</section>`}`);
  };
  const load = async background => { try { items = (await api('/notifications', { background })).notifications; if (!wrap.contains(document.activeElement) || !open) draw(); } catch { /* the next refresh tries again */ } };
  const change = async (method, path, body) => { try { await send(method, path, body); items = (await api('/notifications')).notifications; draw(); } catch (e) { toast(e.message, true); } };
  on(wrap, 'click', '[data-toggle]', () => { open = !open; draw(); $('[data-toggle]', wrap).focus(); });
  on(wrap, 'click', '[data-all]', () => change('POST', '/notifications/read-all'));
  on(wrap, 'click', '[data-read]', b => change('PATCH', `/notifications/${b.dataset.read}`, { read: !items.find(n => n.id === b.dataset.read).read }));
  on(wrap, 'change', '[data-remind]', s => s.value && change('PATCH', `/notifications/${s.dataset.remind}`, { remindInMinutes: Number(s.value) }).then(() => toast('Reminder set.')));
  page.parentElement.addEventListener('click', e => { if (open && wrap.isConnected && !e.composedPath().includes(wrap)) { open = false; draw(); } });
  wrap.addEventListener('keydown', e => { if (e.key === 'Escape' && open) { open = false; draw(); $('[data-toggle]', wrap).focus(); } });
  draw(); load(true); every(60, () => load(true));
}

window.addEventListener('hashchange', route);
window.addEventListener('beforeunload', e => { if (leaving?.dirty?.()) e.preventDefault(); });
window.addEventListener('signed-out', () => { if (!user) return; leaving = null; document.querySelectorAll('dialog').forEach(d => d.close()); signIn('You were signed out. Sign in to continue.'); });
api('/auth/me').then(start, e => signIn(e.status === 401 ? '' : e.message));
