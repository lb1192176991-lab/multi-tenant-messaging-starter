import { messageTone, TEMPLATE_STATUS, TENANT_STATUS, type Tone } from '@/lib/client/format';
import type { MessageStatus, TemplateStatus, TenantStatus } from '@/lib/client/types';

export function Pill({ text, tone = '' }: { text: string; tone?: Tone }) {
  return <span className={`pill ${tone}`.trim()}>{text}</span>;
}

export function TenantStatusPill({ status }: { status: TenantStatus }) {
  const { label, tone } = TENANT_STATUS[status];
  return <Pill text={label} tone={tone} />;
}

export function MessageStatusPill({ status }: { status: MessageStatus }) {
  return <Pill text={status} tone={messageTone(status)} />;
}

export function TemplateStatusPill({ status }: { status: TemplateStatus }) {
  const { label, tone } = TEMPLATE_STATUS[status];
  return <Pill text={label} tone={tone} />;
}
