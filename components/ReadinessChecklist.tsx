import type { ReactNode } from 'react';
import type { Readiness } from '@/lib/client/types';
import { Pill } from './Pill';

const ICON = { done: '\u2713', pending: '\u2026', blocked: '\u00d7' } as const;
const STATE = {
  done: { label: 'Done', tone: 'good' },
  pending: { label: 'In progress', tone: 'warn' },
  blocked: { label: 'Blocked', tone: 'bad' },
} as const;

export interface CheckLike {
  id: string;
  title: string;
  state: 'done' | 'pending' | 'blocked';
  detail: string;
  fix?: string;
  code?: string;
}

// The rows of a checklist. `extra` adds content under one row, for example a link.
export function ChecklistRows({ items, extra }: { items: CheckLike[]; extra?: (item: CheckLike) => ReactNode }) {
  return (
    <ol className="checks-list">
      {items.map((item) => (
        <CheckRow key={item.id} item={item} extra={extra?.(item)} />
      ))}
    </ol>
  );
}

// `templatesLink` adds a link to the Templates page, which only the tenant can open.
export function ReadinessChecklist({ readiness, templatesLink = false }: { readiness: Readiness; templatesLink?: boolean }) {
  return (
    <ChecklistRows
      items={readiness.items}
      extra={(item) =>
        templatesLink && item.id === 'templates' ? (
          <p className="muted">
            <a href="/tenant/templates">Open Templates</a>
          </p>
        ) : null
      }
    />
  );
}

function CheckRow({ item, extra }: { item: CheckLike; extra: ReactNode }) {
  const { label, tone } = STATE[item.state];
  return (
    <li className={`check-item ${item.state}`}>
      <span className="check-icon" aria-hidden="true">
        {ICON[item.state]}
      </span>
      <div className="check-body">
        <div className="check-title">
          <strong>{item.title}</strong>
          <Pill text={label} tone={tone} />
          {item.code && <span className="mono">{item.code}</span>}
        </div>
        <p className="muted">{item.detail}</p>
        {item.fix && (
          <p className="check-fix">
            <strong>Next step: </strong>
            {item.fix}
          </p>
        )}
        {extra}
      </div>
    </li>
  );
}
