'use client';

import { useId } from 'react';
import { MESSAGE_STATUSES } from '@/lib/client/format';
import type { MessageLog } from '@/lib/client/messages';
import type { MessageStatus } from '@/lib/client/types';
import { EMPTY_STATES } from '@/lib/client/guide';
import { Empty, EmptyStep, ErrorNote, Loading } from './Feedback';
import { MessageList } from './MessageList';

interface Props {
  log: MessageLog;
  status: MessageStatus | '';
  onStatus: (status: MessageStatus | '') => void;
}

export function MessageLogPanel({ log, status, onStatus }: Props) {
  const selectId = useId();
  return (
    <div className="stack">
      <div className="toolbar">
        <h2 id="log-title">Message log</h2>
        <label htmlFor={selectId}>
          Status
          <select id={selectId} value={status} onChange={(event) => onStatus(event.target.value as MessageStatus | '')}>
            <option value="">All</option>
            {MESSAGE_STATUSES.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
      </div>
      <p className="muted">The log refreshes every 10 seconds while this tab is open.</p>

      {!log.loaded && <Loading label="Loading messages" />}
      {log.loaded && log.items.length === 0 && log.error === null && (status ? <Empty title={`No ${status} messages`}>Choose another status to see more.</Empty> : <EmptyStep state={EMPTY_STATES.messages} />)}
      {log.items.length > 0 && <MessageList messages={log.items} />}
      <ErrorNote error={log.error} />
      {log.nextCursor && (
        <div>
          <button type="button" className="btn btn-ghost" disabled={log.loadingMore} onClick={() => void log.loadMore()}>
            {log.loadingMore ? 'Loading' : 'Load more'}
          </button>
        </div>
      )}
    </div>
  );
}
