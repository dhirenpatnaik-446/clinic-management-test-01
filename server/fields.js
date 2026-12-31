import { z } from 'zod';

const blankToNull = v => (v === '' || v === undefined ? null : v);
export const text = (label, max, min = 1) => z.string({ error: `${label} is required.` }).trim()
  .min(min, min > 1 ? `${label} is too short.` : `${label} is required.`).max(max, `${label} is too long.`);
export const optionalText = max => z.string().trim().max(max, `Keep this under ${max} characters.`).default('');
export const date = label => z.string({ error: `${label} is required.` }).refine(v => {
  const d = new Date(`${v}T00:00:00Z`);
  return /^\d{4}-\d\d-\d\d$/.test(v) && !Number.isNaN(+d) && d.toISOString().startsWith(v);
}, `${label} is not a valid date.`);
export const time = label => z.string({ error: `${label} is required.` }).regex(/^([01]\d|2[0-3]):[0-5]\d$/, `${label} must be a time, such as 14:30.`);
export const optional = schema => z.preprocess(blankToNull, schema.nullable());
export const number = (label, min, max) => z.coerce.number({ error: `${label} must be a number.` })
  .min(min, `${label} must be at least ${min}.`).max(max, `${label} must be at most ${max}.`);
export const money = label => number(label, 0, 1_000_000).transform(n => Math.round(n * 100) / 100);

/** Stores every number in international form. Ten digits are taken as an Indian mobile. */
export function normalisePhone(value) {
  const digits = value.replace(/\D/g, '');
  if (value.trim().startsWith('+')) return `+${digits}`;
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `+91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  return null;
}
export const phone = z.string({ error: 'Phone number is required.' }).transform((value, ctx) => {
  const result = normalisePhone(value);
  if (!result || !/^\+[0-9]{8,15}$/.test(result) || /[^0-9+() -]/.test(value.trim())) {
    ctx.addIssue({ code: 'custom', message: 'Enter a 10-digit mobile number, or start with + and the country code.' });
    return z.NEVER;
  }
  return result;
});
export const optionalPhone = z.preprocess(blankToNull, phone.nullable()).transform(v => v ?? '');
export const username = z.string({ error: 'Username is required.' }).trim().toLowerCase()
  .regex(/^[a-z0-9][a-z0-9._-]{2,39}$/, 'Usernames are 3 to 40 letters, numbers, dots or dashes.');
export { z };
