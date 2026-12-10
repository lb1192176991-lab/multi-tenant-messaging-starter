import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from './api';
import type { MessagePage, MessageStatus, MessageView } from './types';

export const PAGE_SIZE = 25;

interface LogState {
  items: MessageView[];
  nextCursor: string | null;
  loaded: boolean;
  error: unknown;
  loadingMore: boolean;
  extended: boolean;
}

const EMPTY: LogState = { items: [], nextCursor: null, loaded: false, error: null, loadingMore: false, extended: false };

export interface MessageLog extends LogState {
  loadMore: () => Promise<void>;
  refresh: () => Promise<void>;
}

const url = (status: MessageStatus | '', cursor: string | null): string => {
  const params = new URLSearchParams({ limit: String(PAGE_SIZE) });
  if (status) params.set('status', status);
  if (cursor) params.set('cursor', cursor);
  return `/api/tenant/messages?${params}`;
};

// First page plus any pages loaded with "Load more". A refresh replaces the first page and keeps the older ones.
export function useMessageLog(status: MessageStatus | ''): MessageLog {
  const [state, setState] = useState<LogState>(EMPTY);
  const generation = useRef(0);
  const refreshes = useRef(0);

  const refresh = useCallback(async () => {
    const gen = generation.current;
    const seq = ++refreshes.current;
    try {
      const page = await api<MessagePage>(url(status, null));
      if (gen !== generation.current || seq !== refreshes.current) return;
      setState((prev) => {
        const head = new Set(page.items.map((item) => item.id));
        const tail = prev.extended ? prev.items.filter((item) => !head.has(item.id)) : [];
        return { ...prev, items: [...page.items, ...tail], nextCursor: prev.extended ? prev.nextCursor : page.nextCursor, loaded: true, error: null };
      });
    } catch (error) {
      if (gen === generation.current) setState((prev) => (prev.loaded ? prev : { ...prev, loaded: true, error }));
    }
  }, [status]);

  const from = state.nextCursor;
  const loadMore = useCallback(async () => {
    if (!from) return;
    const gen = generation.current;
    setState((prev) => ({ ...prev, loadingMore: true, error: null }));
    try {
      const page = await api<MessagePage>(url(status, from));
      if (gen !== generation.current) return;
      setState((prev) => {
        const known = new Set(prev.items.map((item) => item.id));
        const more = page.items.filter((item) => !known.has(item.id));
        return { ...prev, items: [...prev.items, ...more], nextCursor: page.nextCursor, loadingMore: false, extended: true };
      });
    } catch (error) {
      if (gen === generation.current) setState((prev) => ({ ...prev, loadingMore: false, error }));
    }
  }, [status, from]);

  useEffect(() => {
    generation.current += 1;
    setState(EMPTY);
    void refresh();
  }, [refresh]);

  return { ...state, loadMore, refresh };
}
