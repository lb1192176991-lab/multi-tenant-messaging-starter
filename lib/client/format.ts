import type { MessageStatus, TemplateStatus, TenantStatus } from './types';

export type Tone = 'good' | 'warn' | 'bad' | 'info' | '';

export const errorMessage = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const TENANT_STATUS: Record<TenantStatus, { label: string; tone: Tone }> = {
  provisioning: { label: 'Provisioning', tone: 'info' },
  ready: { label: 'Ready', tone: 'good' },
  needs_attention: { label: 'Needs attention', tone: 'warn' },
  failed: { label: 'Failed', tone: 'bad' },
};

export const TEMPLATE_STATUS: Record<TemplateStatus, { label: string; tone: Tone }> = {
  APPROVED: { label: 'Approved', tone: 'good' },
  PENDING: { label: 'In review', tone: 'warn' },
  REJECTED: { label: 'Rejected', tone: 'bad' },
  OTHER: { label: 'Not available', tone: '' },
};

export const MESSAGE_STATUSES: readonly MessageStatus[] = ['queued', 'scheduled', 'sent', 'delivered', 'read', 'failed', 'blocked', 'filtered', 'cancelled'];

const MESSAGE_TONE: Record<MessageStatus, Tone> = {
  queued: 'info',
  scheduled: 'info',
  sent: 'info',
  delivered: 'good',
  read: 'good',
  failed: 'bad',
  blocked: 'bad',
  filtered: 'bad',
  cancelled: '',
};

export const messageTone = (status: MessageStatus): Tone => MESSAGE_TONE[status];

export const channelName = (channel: string | null): string => (channel ? channel.toUpperCase() : 'Channel not known yet');

export const count = (value: number): string => value.toLocaleString('en-US');

// Sent reports a bare number. The currency is not stated, so none is shown.
export const price = (value: number | null): string | null =>
  value === null ? null : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 6 });

const dateTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

export const when = (iso: string): string => {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? iso : dateTime.format(time);
};

export function ago(iso: string, now = Date.now()): string {
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (Number.isNaN(seconds)) return iso;
  if (seconds < 60) return 'just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `${Math.floor(seconds / 86400)} d ago`;
}

export const plural = (n: number, one: string, many = `${one}s`): string => `${count(n)} ${n === 1 ? one : many}`;
