import { PostgresStore } from '../src/postgres-store';
import type { SqlStore } from '../src/sql-store';
import { SqliteStore } from '../src/sqlite-store';
import type { Store } from '../src/store';

export const POSTGRES_URL = process.env.TEST_DATABASE_URL ?? '';

const TABLES = 'tenants, tenant_users, contacts, messages, seen_events, unattributed_events, pending_status';

// SQLite in memory, or Postgres with every table emptied when TEST_DATABASE_URL is set.
export async function openTestStore(): Promise<{ store: Store; close(): Promise<void> }> {
  if (POSTGRES_URL) {
    const store = await PostgresStore.connect(POSTGRES_URL);
    await store.backend.run(`TRUNCATE ${TABLES}`);
    return { store, close: () => store.close() };
  }
  const store = new SqliteStore(':memory:');
  return { store, close: () => store.close() };
}

// Reads rows the Store interface does not expose. Placeholders are `?` on both databases.
export function rawRows<T = Record<string, unknown>>(store: Store, sql: string, params: unknown[] = []): Promise<T[]> {
  return (store as SqlStore).backend.query<T>(sql, params);
}
