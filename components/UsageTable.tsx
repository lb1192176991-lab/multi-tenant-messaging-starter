import { count, price } from '@/lib/client/format';
import type { UsageDay, UsageTotals } from '@/lib/client/types';
import { EMPTY_STATES } from '@/lib/client/guide';
import { Empty, EmptyStep } from './Feedback';

// `tenantView` adds the link to the tenant's Messages page, which only a signed in tenant can open.
export function UsageTable({ days, totals, tenantView = false }: { days: UsageDay[]; totals: UsageTotals; tenantView?: boolean }) {
  if (days.length === 0) return tenantView ? <EmptyStep state={EMPTY_STATES.usage} /> : <Empty title={EMPTY_STATES.usage.title}>{EMPTY_STATES.usage.next}</Empty>;
  return (
    <div className="stack">
      <div className="table-wrap">
        <table className="table">
          <caption className="sr-only">Messages by day in UTC</caption>
          <thead>
            <tr>
              <th scope="col">Day (UTC)</th>
              <th scope="col">Sent</th>
              <th scope="col">Delivered</th>
              <th scope="col">Failed</th>
              <th scope="col">Price as reported by Sent</th>
            </tr>
          </thead>
          <tbody>
            {days.map((day) => (
              <tr key={day.day}>
                <th scope="row">{day.day}</th>
                <td>{count(day.sent)}</td>
                <td>{count(day.delivered)}</td>
                <td>{count(day.failed)}</td>
                <td>{price(day.price) ?? '0.00'}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td>{count(totals.sent)}</td>
              <td>{count(totals.delivered)}</td>
              <td>{count(totals.failed)}</td>
              <td>{price(totals.price) ?? '0.00'}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="muted">Sent counts every accepted message. Delivered counts delivered and read. Failed counts failed, blocked and filtered. Prices are summed as Sent reports them.</p>
    </div>
  );
}
