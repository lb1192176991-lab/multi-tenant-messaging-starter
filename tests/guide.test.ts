import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { expiredSessionTarget } from '../lib/client/api';
import {
  browserStorage,
  COPY_BLOCKED,
  COPY_OK,
  COPY_UNAVAILABLE,
  copyText,
  EMPTY_STATES,
  exclusive,
  GETTING_STARTED_KEY,
  GETTING_STARTED_STEPS,
  type KeyValueStore,
  readDismissed,
  shouldShowGettingStarted,
  writeDismissed,
} from '../lib/client/guide';

const memory = (): KeyValueStore & { data: Map<string, string> } => {
  const data = new Map<string, string>();
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => void data.set(key, value) };
};

const blocked: KeyValueStore = {
  getItem() {
    throw new Error('blocked');
  },
  setItem() {
    throw new Error('blocked');
  },
};

describe('the getting started guide', () => {
  test('lists the five steps in order, each with a title and a detail', () => {
    assert.deepEqual(
      GETTING_STARTED_STEPS.map((step) => step.title),
      ['Check Platform setup', 'Create a tenant', 'Share the owner password', 'The tenant creates a template', 'The tenant sends'],
    );
    for (const step of GETTING_STARTED_STEPS) {
      assert.ok(step.detail.length > 20);
      if (step.href) {
        assert.match(step.href, /^\/(operator|tenant)/);
        assert.ok(step.linkText);
      }
    }
  });

  test('shows only while there are no tenants and it was not dismissed', () => {
    assert.equal(shouldShowGettingStarted({ tenantCount: 0, dismissed: false }), true);
    assert.equal(shouldShowGettingStarted({ tenantCount: 0, dismissed: true }), false);
    assert.equal(shouldShowGettingStarted({ tenantCount: 1, dismissed: false }), false);
  });

  test('remembers the dismissal', () => {
    const store = memory();
    assert.equal(readDismissed(store), false);
    assert.equal(writeDismissed(store), true);
    assert.equal(store.data.get(GETTING_STARTED_KEY), '1');
    assert.equal(readDismissed(store), true);
  });

  test('works when the browser blocks storage', () => {
    assert.equal(readDismissed(blocked), false);
    assert.equal(writeDismissed(blocked), false);
    assert.equal(readDismissed(null), false);
    assert.equal(writeDismissed(null), false);
    assert.equal(browserStorage(), null);
  });
});

describe('the empty states', () => {
  test('every one names what is missing and the next step', () => {
    for (const state of Object.values(EMPTY_STATES)) {
      assert.ok(state.title.length > 0);
      assert.ok(state.next.length > 20);
    }
  });

  test('a link always comes with its text and points inside the app', () => {
    for (const state of Object.values(EMPTY_STATES) as { href?: string; linkText?: string }[]) {
      assert.equal(Boolean(state.href), Boolean(state.linkText));
      if (state.href) assert.match(state.href, /^\/(operator|tenant)/);
    }
  });

  test('the tenant list points at creating a tenant', () => {
    assert.equal(EMPTY_STATES.tenants.title, 'Create your first tenant');
    assert.equal(EMPTY_STATES.tenants.href, '/operator/tenants/new');
  });
});

describe('copyText', () => {
  test('reports success', async () => {
    let written = '';
    const result = await copyText(async (text) => {
      written = text;
    }, 'abc');
    assert.deepEqual(result, { ok: true, message: COPY_OK });
    assert.equal(written, 'abc');
  });

  test('reports a blocked clipboard instead of throwing', async () => {
    const result = await copyText(async () => {
      throw new Error('NotAllowedError');
    }, 'abc');
    assert.deepEqual(result, { ok: false, message: COPY_BLOCKED });
  });

  test('reports a missing clipboard', async () => {
    assert.deepEqual(await copyText(undefined, 'abc'), { ok: false, message: COPY_UNAVAILABLE });
  });
});

describe('exclusive', () => {
  test('ignores a second call while the first runs and allows one afterwards', async () => {
    const run = exclusive();
    let calls = 0;
    let release: () => void = () => {};
    const first = run(
      () =>
        new Promise<string>((resolve) => {
          calls++;
          release = () => resolve('done');
        }),
    );
    const second = await run(async () => {
      calls++;
      return 'again';
    });
    assert.deepEqual(second, { ran: false });
    release();
    assert.deepEqual(await first, { ran: true, value: 'done' });
    assert.deepEqual(await run(async () => 'next'), { ran: true, value: 'next' });
    assert.equal(calls, 1);
  });

  test('frees the slot after a failure', async () => {
    const run = exclusive();
    await assert.rejects(
      run(async () => {
        throw new Error('boom');
      }),
      /boom/,
    );
    assert.deepEqual(await run(async () => 1), { ran: true, value: 1 });
  });
});

describe('expiredSessionTarget', () => {
  test('sends a lapsed session back to its sign in page with the expired flag', () => {
    assert.equal(expiredSessionTarget('/api/operator/tenants'), '/operator?expired=1');
    assert.equal(expiredSessionTarget('/api/tenant/messages'), '/tenant/login?expired=1');
  });

  test('keeps the person on the page when the 401 answers a sign in or password check', () => {
    assert.equal(expiredSessionTarget('/api/operator/login'), null);
    assert.equal(expiredSessionTarget('/api/tenant/login'), null);
    assert.equal(expiredSessionTarget('/api/tenant/password'), null);
    assert.equal(expiredSessionTarget('/api/config'), null);
  });
});
