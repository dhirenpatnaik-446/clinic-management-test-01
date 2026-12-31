import { $, act, api, confirm, day, dialog, field, head, html, input, moment, on, onSubmit, phone, put, send, showPassword, tag } from '../ui.js';
import { log } from './admin.js';

export async function clinics(page) {
  put(page, html`${head('Clinics', 'Manage clinic accounts. Patient records are never visible here.', html`<button class="button main" data-add>Add clinic</button>`)}<div class="sheet scroll" data-live></div>`);
  const load = async () => {
    const { clinics: list } = await api('/platform/clinics');
    put($('[data-live]', page), list.length ? html`<table><thead><tr><th>Clinic</th><th>Doctors</th><th>Accounts</th><th>Appointments, 30 days</th><th>Last sign-in</th><th>Status</th><th></th></tr></thead><tbody>${list.map(c => html`<tr><td><strong>${c.name}</strong><small>Since ${day(c.created_at.slice(0, 10))}${c.phone && `, ${phone(c.phone)}`}</small></td><td>${c.doctors}</td><td>${c.users}</td><td>${c.appointments_30d}</td><td class="nowrap">${moment(c.last_active) || 'Never'}</td><td>${tag(c.status)}</td>
      <td><div class="row"><button class="link" data-reset="${c.id}" data-name="${c.admin_username}">Reset administrator</button><button class="link ${c.status === 'active' ? 'danger' : ''}" data-status="${c.id}" data-to="${c.status === 'active' ? 'suspended' : 'active'}" data-name="${c.name}">${c.status === 'active' ? 'Suspend' : 'Activate'}</button></div></td></tr>`)}</tbody></table>` : html`<p class="none">No clinics yet. Add the first one to create its administrator account.</p>`);
  };
  await load();
  on(page, 'click', '[data-add]', async () => {
    const r = await dialog(html`<form><h2>Add clinic</h2>${field('name', 'Clinic name', input('name'))}${field('phone', 'Phone (optional)', input('phone', 'type="tel"'))}${field('address', 'Address (optional)', input('address'))}${field('adminName', 'Administrator name', input('adminName'))}${field('adminUsername', 'Administrator username', input('adminUsername', 'autocapitalize="none" spellcheck="false"'), { hint: 'They sign in with this and add their own doctors and staff.' })}
      <div class="form-end"><button class="button" type="button" data-close>Go back</button><button class="button main">Add clinic</button></div></form>`, (d, close) => onSubmit($('form', d), async v => close(await send('POST', '/platform/clinics', v))));
    if (r) { await showPassword(r); load(); }
  });
  on(page, 'click', '[data-status]', async b => {
    const off = b.dataset.to === 'suspended';
    if (off && !await confirm('Suspend this clinic?', `Everyone at ${b.dataset.name} is signed out now and cannot sign in until you activate it. Nothing is deleted.`, 'Suspend clinic')) return;
    if (await act(b, () => send('PATCH', `/platform/clinics/${b.dataset.status}`, { status: b.dataset.to }), off ? 'Clinic suspended.' : 'Clinic activated.')) load();
  });
  on(page, 'click', '[data-reset]', async b => {
    if (!await confirm('Reset the administrator password?', `${b.dataset.name} is signed out everywhere and given a new temporary password. Confirm who is asking first.`, 'Reset password')) return;
    const r = await act(b, () => send('POST', `/platform/clinics/${b.dataset.reset}/reset-admin`));
    if (r) showPassword(r);
  });
}
export async function platformActivity(page) { put(page, html`${head('Activity log', 'Sign-ins and account changes across every clinic.')}${log((await api('/platform/audit')).entries, true)}`); }
