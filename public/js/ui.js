// ── Safe HTML ── every value put into html`` is escaped unless it is itself html``.
class Safe { constructor(s) { this.s = s; } toString() { return this.s; } }
const escape = v => String(v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const part = v => v instanceof Safe ? v.s : Array.isArray(v) ? v.map(part).join('') : v === null || v === undefined || v === false ? '' : escape(v);
export const html = (strings, ...values) => new Safe(strings.reduce((out, s, i) => out + part(values[i - 1]) + s));
export const put = (el, content) => { el.innerHTML = part(content); return el; };
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
export const on = (root, type, selector, fn) => root.addEventListener(type, e => { const t = e.target.closest(selector); if (t && root.contains(t)) fn(t, e); });

const PATHS = {
  queue: 'M4 6h10M4 12h16M4 18h12', plus: 'M12 5v14M5 12h14', book: 'M5 4h12a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2zM9 9h6M9 13h6',
  repeat: 'M4 12a8 8 0 0 1 14-5l2 2M20 4v5h-5M20 12a8 8 0 0 1-14 5l-2-2M4 20v-5h5', rupee: 'M7 5h11M7 9.5h11M7 5h4a4.5 4.5 0 0 1 0 9H7l8 6',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.500 20a6.500 6.500 0 0 1 13 0M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500a6.500 6.500 0 0 1 3.500 5.500',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.500 2', gear: 'M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4', shield: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM9 12l2 2 4-4',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.500 2h-15zM10 21h4', clinic: 'M4 21V8l8-5 8 5v13zM12 9v6M9 12h6',
};
export const icon = name => new Safe(`<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${PATHS[name]}"/></svg>`);

// ── Formatting ──
export const settings = { timezone: 'Asia/Kolkata' };
export const money = n => `₹${Number(n ?? 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const day = v => v ? new Date(`${v}T00:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) : '';
export const clock = v => v ? (/^\d\d:\d\d$/.test(v) ? new Date(`1970-01-01T${v}:00Z`).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' })
  : new Date(v).toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: settings.timezone })) : '';
export const moment = v => v ? new Date(v).toLocaleString('en-IN', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: settings.timezone }) : '';
export const today = () => new Date().toLocaleDateString('en-CA', { timeZone: settings.timezone });
export const addDays = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
export const minutes = n => n < 60 ? `${n} min` : `${Math.floor(n / 60)} h ${String(n % 60).padStart(2, '0')} min`;
export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
export const phone = p => p?.startsWith('+91') && p.length === 13 ? `${p.slice(3, 8)} ${p.slice(8)}` : p ?? '';
export const whatsapp = (to, message) => `https://wa.me/${to.replace(/\D/g, '')}?text=${encodeURIComponent(message)}`;

const STATUS = {
  waiting: ['Waiting', 'wait-tag'], scheduled: ['Scheduled', ''], consulting: ['In consultation', 'now-tag'], completed: ['Completed', 'good'],
  no_show: ['No-show', 'bad'], cancelled: ['Cancelled', ''], unmarked: ['Not marked', 'bad'],
  pending: ['Pending', 'wait-tag'], paid: ['Paid, to verify', 'wait-tag'], verified: ['Verified', 'good'], approved: ['Approved', 'good'], declined: ['Declined', 'bad'],
  active: ['Active', 'good'], inactive: ['Inactive', ''], suspended: ['Suspended', 'bad'],
};
export const tag = status => html`<span class="tag ${STATUS[status][1]}">${STATUS[status][0]}</span>`;
export const statusName = s => STATUS[s][0];

// ── Server ──
export async function api(path, { method = 'GET', body, background } = {}) {
  let res;
  try {
    res = await fetch(`/api${path}`, { method, headers: { ...(method !== 'GET' && { 'content-type': 'application/json' }), ...(background && { 'x-background': '1' }) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
  } catch { throw Object.assign(new Error('Could not reach ClinicDesk. Check the internet connection and try again.'), { offline: true }); }
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  if (res.status === 401 && !path.startsWith('/auth/')) window.dispatchEvent(new Event('signed-out'));
  throw Object.assign(new Error(data.error ?? 'Something went wrong. Try again.'), { status: res.status, fields: data.fields });
}
export const send = (method, path, body) => api(path, { method, body });

let toastTimer;
export function toast(message, bad = false) {
  const t = $('#toast');
  t.textContent = message; t.className = bad ? 'show bad' : 'show';
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, bad ? 6000 : 3200);
}
/** Runs an action from a button: blocks double clicks and reports failure. Returns true on success. */
export async function act(button, fn, done) {
  if (button) button.disabled = true;
  try { const r = await fn(); if (done) toast(done); return r ?? true; }
  catch (e) { toast(e.message, true); return false; }
  finally { if (button?.isConnected) button.disabled = false; }
}

// ── Forms ──
export const field = (name, label, control, { hint, size = '' } = {}) => html`<div class="field ${size}" data-field="${name}"><label for="${name}">${label}</label>${control}${hint && html`<span class="hint">${hint}</span>`}</div>`;
export const input = (name, attrs = '', value = '') => html`<input class="input" id="${name}" name="${name}" value="${value}" ${new Safe(attrs)}>`;
export const select = (name, options, value, attrs = '') => html`<select class="input" id="${name}" name="${name}" ${new Safe(attrs)}>${options.map(o => { const [v, l, off] = Array.isArray(o) ? o : [o, o]; return html`<option value="${v}" ${String(v) === String(value ?? '') ? 'selected' : ''} ${off ? 'disabled' : ''}>${l}</option>`; })}</select>`;
export const values = form => Object.fromEntries(new FormData(form));

export function showErrors(form, error) {
  $$('.error, .problem', form).forEach(e => e.remove());
  $$('[aria-invalid]', form).forEach(e => e.removeAttribute('aria-invalid'));
  if (!error) return;
  let first;
  for (const [name, message] of Object.entries(error.fields ?? {})) {
    const control = form.elements[name];
    if (!control?.closest) continue;
    const id = `${name}-error`;
    control.setAttribute('aria-invalid', 'true'); control.setAttribute('aria-describedby', id);
    control.closest('.field')?.insertAdjacentHTML('beforeend', part(html`<span class="error" id="${id}">${message}</span>`));
    first ??= control;
  }
  if (first) first.focus();
  else form.insertAdjacentHTML('afterbegin', part(html`<p class="problem" role="alert">${error.message}</p>`));
}
export function onSubmit(form, fn) {
  form.noValidate = true;
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const button = e.submitter ?? $('[type=submit], button:not([type])', form);
    showErrors(form); button.disabled = true;
    try { await fn(values(form), button); } catch (error) { showErrors(form, error); if (!error.status && !error.offline) console.error(error); }
    finally { if (button.isConnected) button.disabled = false; }
  });
}

/** Opens a dialog. `setup(dialog, close)` wires it; resolves with the value passed to close(). */
export function dialog(content, setup) {
  return new Promise(resolve => {
    const d = document.createElement('dialog');
    put(d, content);
    document.body.append(d);
    let result;
    const close = value => { result = value; d.close(); };
    d.addEventListener('close', () => { d.remove(); resolve(result); });
    on(d, 'click', '[data-close]', () => close());
    setup?.(d, close);
    d.showModal();
  });
}
export const confirm = (title, message, action, danger = true) => dialog(html`<div class="stack"><h2>${title}</h2><p>${message}</p>
  <div class="form-end"><button class="button" data-close>Go back</button><button class="button ${danger ? 'danger' : 'main'}" data-yes>${action}</button></div></div>`,
  (d, close) => on(d, 'click', '[data-yes]', () => close(true)));
export const showPassword = ({ username, password }) => dialog(html`<div class="stack"><h2>Sign-in details</h2>
  <p>Write these down now. The password is shown only once, and they will choose their own at first sign-in.</p>
  <div class="secret">${username}<br>${password}</div><div class="form-end"><button class="button main" data-close>I have saved these</button></div></div>`);
export const head = (title, sub, tools) => html`<header class="page-head"><div><h1>${title}</h1>${sub && html`<p>${sub}</p>`}</div><div class="tools">${tools}<div class="bell-wrap" data-bell></div></div></header>`;
