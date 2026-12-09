export const E164 = /^\+[1-9]\d{6,14}$/;

// Adds the default country code to numbers typed without one. A leading + or 00 is taken as a full number.
export function normalizePhone(typed: string, code: string): string {
  const trimmed = typed.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) return `+${digits}`;
  if (digits.startsWith('00')) return `+${digits.slice(2)}`;
  if (code === '+1' && digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return `${code}${digits.replace(/^0+/, '')}`;
}

export function formatPhone(e164: string): string {
  const match = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(e164);
  return match ? `+1 ${match[1]} ${match[2]} ${match[3]}` : e164;
}
