import type { ReactNode } from 'react';

export function PageHead({ eyebrow, title, lede, children }: { eyebrow: string; title: string; lede?: string; children?: ReactNode }) {
  return (
    <section className="band pad page-head">
      <div>
        <p className="eyebrow">{eyebrow}</p>
        <h1>{title}</h1>
        {lede && <p className="lede">{lede}</p>}
      </div>
      {children && <div className="head-actions">{children}</div>}
    </section>
  );
}

interface SectionProps {
  id: string;
  title: string;
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
}

export function Section({ id, title, hint, actions, children }: SectionProps) {
  return (
    <section className="band pad" aria-labelledby={`${id}-title`}>
      <div className="section-title">
        <h2 id={`${id}-title`}>{title}</h2>
        {actions}
      </div>
      {hint && <p className="section-hint">{hint}</p>}
      {children}
    </section>
  );
}

export interface Tile {
  label: string;
  value: string;
  tone?: 'good' | 'warn' | 'bad';
}

export function Tiles({ items }: { items: Tile[] }) {
  return (
    <dl className="stats">
      {items.map((item) => (
        <div key={item.label} className={`stat ${item.tone ?? ''}`.trim()}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
