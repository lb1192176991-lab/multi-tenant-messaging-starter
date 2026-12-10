import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { addTotals, fillDays, firstUsageDay, utcDay } from '../src/messages';
import { createHarness, DAY, type Harness, sentError, START, type TenantActor } from './helpers';

const TODAY = utcDay(START);

async function sendAndGetSentId(h: Harness, tenant: TenantActor, phone: string) {
  const view = await h.sendText(tenant, phone);
  return (await h.store.getMessage(tenant.id, view.id))?.sentMessageId as string;
}

describe('usage report', () => {
  test('an empty tenant gets 30 zero days ending today, oldest first', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('GET', '/api/tenant/usage');
    assert.equal(res.status, 200);
    assert.equal(res.body.days.length, 30);
    assert.equal(res.body.days[29].day, TODAY);
    assert.equal(res.body.days[0].day, utcDay(START - 29 * DAY));
    assert.deepEqual(res.body.days[10], { day: utcDay(START - 19 * DAY), sent: 0, delivered: 0, failed: 0, price: 0 });
    assert.deepEqual(res.body.totals, { sent: 0, delivered: 0, failed: 0, price: 0 });
    const days = res.body.days.map((d: { day: string }) => d.day);
    assert.deepEqual(days, [...days].sort());
  });

  test('days selects the window and is limited to 90', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('GET', '/api/tenant/usage?days=7')).body.days.length, 7);
    assert.equal((await tenant.call('GET', '/api/tenant/usage?days=1')).body.days.length, 1);
    assert.equal((await tenant.call('GET', '/api/tenant/usage?days=90')).body.days.length, 90);
    for (const bad of ['0', '91', '-3', 'x', '1.5']) {
      assert.equal((await tenant.call('GET', `/api/tenant/usage?days=${bad}`)).status, 400, bad);
    }
  });

  test('sent counts accepted messages, delivered counts delivered and read, failed counts the failures', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const one = await sendAndGetSentId(h, tenant, '+15550100401');
    const two = await sendAndGetSentId(h, tenant, '+15550100402');
    h.sent.failSendTo('+15550100403', sentError(400, 'DELIVERY_003', 'No sender'));
    await tenant.call('POST', '/api/tenant/messages', { phones: ['+15550100403'], text: 'Hello' });
    await h.webhook(h.statusEvent(tenant.profileId, one, 'delivered'));
    await h.webhook(h.statusEvent(tenant.profileId, two, 'delivered'));
    await h.webhook(h.statusEvent(tenant.profileId, two, 'read'));
    const { body } = await tenant.call('GET', '/api/tenant/usage');
    assert.deepEqual(body.days[29], { day: TODAY, sent: 2, delivered: 2, failed: 1, price: 0 });
    assert.deepEqual(body.totals, { sent: 2, delivered: 2, failed: 1, price: 0 });
  });

  test('a message accepted by Sent that later fails counts as sent and as failed', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const id = await sendAndGetSentId(h, tenant, '+15550100401');
    await h.webhook(h.statusEvent(tenant.profileId, id, 'failed', { reason_code: 'DELIVERY_007', reason: 'x' }));
    const { body } = await tenant.call('GET', '/api/tenant/usage');
    assert.deepEqual(body.totals, { sent: 1, delivered: 0, failed: 1, price: 0 });
  });

  test('blocked and filtered count as failed', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const one = await sendAndGetSentId(h, tenant, '+15550100401');
    const two = await sendAndGetSentId(h, tenant, '+15550100402');
    await h.webhook(h.statusEvent(tenant.profileId, one, 'blocked', { reason_code: 'BUSINESS_004', reason: 'x' }));
    await h.webhook(h.statusEvent(tenant.profileId, two, 'filtered', { reason_code: 'DELIVERY_007', reason: 'x' }));
    assert.equal((await tenant.call('GET', '/api/tenant/usage')).body.totals.failed, 2);
  });

  test('price sums the known prices and ignores unknown ones, without floating point noise', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const ids = [];
    for (const phone of ['+15550100401', '+15550100402', '+15550100403']) ids.push(await sendAndGetSentId(h, tenant, phone));
    h.sent.prices.set(ids[0] as string, 0.1);
    h.sent.prices.set(ids[1] as string, 0.2);
    for (const id of ids) await h.webhook(h.statusEvent(tenant.profileId, id, 'delivered'));
    const { body } = await tenant.call('GET', '/api/tenant/usage');
    assert.equal(body.totals.price, 0.3);
    assert.equal(body.totals.delivered, 3);
  });

  test('gaps between active days are filled with zeros', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await h.sendText(tenant, '+15550100401');
    h.clock.advance(5 * DAY);
    await h.signInTenant(tenant);
    await h.sendText(tenant, '+15550100402');
    const { body } = await tenant.call('GET', '/api/tenant/usage?days=7');
    assert.deepEqual(body.days.map((d: { sent: number }) => d.sent), [0, 1, 0, 0, 0, 0, 1]);
    assert.equal(body.days.length, 7);
    assert.equal(body.totals.sent, 2);
  });

  test('messages older than the window are not counted', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await h.sendText(tenant, '+15550100401');
    h.clock.advance(31 * DAY);
    await h.signInTenant(tenant);
    const { body } = await tenant.call('GET', '/api/tenant/usage');
    assert.equal(body.totals.sent, 0);
    const wide = await tenant.call('GET', '/api/tenant/usage?days=90');
    assert.equal(wide.body.totals.sent, 1);
  });

  test('days are UTC days', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.clock.set(Date.parse('2026-03-10T23:59:59.000Z'));
    await h.sendText(tenant, '+15550100401');
    h.clock.set(Date.parse('2026-03-11T00:00:01.000Z'));
    await h.signInTenant(tenant);
    await h.sendText(tenant, '+15550100402');
    const { body } = await tenant.call('GET', '/api/tenant/usage?days=2');
    assert.deepEqual(body.days.map((d: { day: string; sent: number }) => [d.day, d.sent]), [['2026-03-10', 1], ['2026-03-11', 1]]);
  });
});

describe('operator totals', () => {
  test('the list shows 30 day totals per tenant from one grouped query', async () => {
    const h = await createHarness();
    const a = await h.tenant();
    const b = await h.tenant();
    await h.tenant();
    await h.sendText(a, '+15550100401');
    await h.sendText(a, '+15550100402');
    await h.sendText(b, '+15550100403');
    const originalTotals = h.store.usageTotals.bind(h.store);
    let queries = 0;
    h.store.usageTotals = async (from, tenantId) => {
      queries++;
      return originalTotals(from, tenantId);
    };
    const originalUsers = h.store.listUsers.bind(h.store);
    let userQueries = 0;
    h.store.listUsers = async (tenantId) => {
      userQueries++;
      return originalUsers(tenantId);
    };
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/tenants');
    assert.equal(queries, 1);
    assert.equal(userQueries, 0);
    const byId = new Map(res.body.tenants.map((t: { id: string; usage30d: { sent: number } }) => [t.id, t.usage30d.sent]));
    assert.equal(byId.get(a.id), 2);
    assert.equal(byId.get(b.id), 1);
    assert.equal(res.body.totals.usage30d.sent, 3);
    assert.equal(res.body.totals.tenants, 3);
    assert.equal(res.body.totals.ready, 3);
  });

  test('a tenant with no messages has zero totals', async () => {
    const h = await createHarness();
    await h.tenant();
    const operator = await h.signInOperator();
    const res = await operator.call('GET', '/api/operator/tenants');
    assert.deepEqual(res.body.tenants[0].usage30d, { sent: 0, delivered: 0, failed: 0, price: 0 });
  });

  test('the detail carries 30 filled days', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await h.sendText(tenant);
    const operator = await h.signInOperator();
    const res = await operator.call('GET', `/api/operator/tenants/${tenant.id}`);
    assert.equal(res.body.usageByDay.length, 30);
    assert.equal(res.body.usageByDay[29].sent, 1);
    assert.equal(res.body.recentMessages.length, 1);
  });
});

describe('usage helpers', () => {
  test('fillDays fills gaps and keeps the stored rows', () => {
    const rows = [{ day: '2026-03-08', sent: 2, delivered: 1, failed: 0, price: 0.5 }];
    const days = fillDays(rows, '2026-03-10', 4);
    assert.deepEqual(days.map((d) => d.day), ['2026-03-07', '2026-03-08', '2026-03-09', '2026-03-10']);
    assert.equal(days[1]?.sent, 2);
    assert.equal(days[3]?.sent, 0);
  });

  test('fillDays crosses month and year ends', () => {
    assert.deepEqual(fillDays([], '2027-01-02', 4).map((d) => d.day), ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02']);
  });

  test('firstUsageDay is days minus one days back', () => {
    assert.equal(firstUsageDay(START, 1), TODAY);
    assert.equal(firstUsageDay(START, 30), utcDay(START - 29 * DAY));
  });

  test('addTotals rounds the price', () => {
    assert.equal(addTotals({ sent: 1, delivered: 0, failed: 0, price: 0.1 }, { sent: 1, delivered: 0, failed: 0, price: 0.2 }).price, 0.3);
  });
});
