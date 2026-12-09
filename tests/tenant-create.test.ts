import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createHarness, noSenderChannels, sentError, usMarket } from './helpers';
import { rawRows } from './store-open';

describe('creating a tenant', () => {
  test('creates the tenant, the owner and the Sent profile, and answers 201 with a one time password', async () => {
    const h = await createHarness();
    const res = await h.createTenant({ name: 'Maple Street Dental', shortName: 'Maple', email: 'Owner@Example.com' });
    assert.equal(res.status, 201);
    assert.equal(res.body.tenant.name, 'Maple Street Dental');
    assert.equal(res.body.tenant.shortName, 'Maple');
    assert.equal(res.body.tenant.ownerEmail, 'owner@example.com');
    assert.equal(res.body.tenant.profileId, 'prof-1');
    assert.equal(res.body.tenant.status, 'ready');
    assert.match(res.body.ownerPassword, /^[A-HJ-NP-Za-km-z2-9]{16}$/);
  });

  test('calls Sent once with the idempotency key tenant-<id>-create-<attempt> and no profile header', async () => {
    const h = await createHarness();
    const res = await h.createTenant();
    const [call] = h.sent.of('createProfile');
    assert.equal(h.sent.of('createProfile').length, 1);
    assert.equal(call?.idempotencyKey, `tenant-${res.body.tenant.id}-create-1`);
    assert.equal(call?.scope, 'organization');
    assert.equal(call?.profileId, null);
  });

  test('passes the compliance and billing choices to Sent', async () => {
    const h = await createHarness();
    await h.createTenant({ inheritCompliance: false, billing: 'profile' });
    await h.createTenant({ inheritCompliance: true, billing: 'organization' });
    const [own, shared] = h.sent.of('createProfile').map((c) => c.input as { inheritCompliance: boolean; billing: string });
    assert.deepEqual([own?.inheritCompliance, own?.billing], [false, 'profile']);
    assert.deepEqual([shared?.inheritCompliance, shared?.billing], [true, 'organization']);
  });

  test('never stores the password in plain text', async () => {
    const h = await createHarness();
    const res = await h.createTenant();
    const rows = await rawRows<{ password_hash: string }>(h.store, 'SELECT password_hash FROM tenant_users');
    assert.equal(rows.length, 1);
    assert.match(rows[0]?.password_hash ?? '', /^scrypt\$16384\$8\$1\$/);
    assert.ok(!(rows[0]?.password_hash ?? '').includes(res.body.ownerPassword));
  });

  test('the owner can sign in with the returned password', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const me = await tenant.call('GET', '/api/tenant/me');
    assert.equal(me.status, 200);
    assert.equal(me.body.user.email, tenant.email);
  });

  test('a tenant with an active home sender is ready', async () => {
    const h = await createHarness();
    const res = await h.createTenant();
    assert.equal(res.body.tenant.status, 'ready');
    assert.match(res.body.tenant.statusDetail, /Ready to send to US/);
  });

  test('a tenant without a sender needs attention and says what to do', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = noSenderChannels();
    const res = await h.createTenant();
    assert.equal(res.body.tenant.status, 'needs_attention');
    assert.match(res.body.tenant.statusDetail, /Add a sender/);
  });

  test('a registration still pending leaves the tenant needing attention with a wait note', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = { sms: [usMarket({ status: 'PENDING_REVIEW', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] };
    const res = await h.createTenant();
    assert.equal(res.body.tenant.status, 'needs_attention');
    const operator = await h.signInOperator();
    const detail = await operator.call('GET', `/api/operator/tenants/${res.body.tenant.id}`);
    const sender = detail.body.readiness.items.find((i: { id: string }) => i.id === 'sender');
    assert.equal(sender.state, 'pending');
    assert.match(sender.detail, /1 to 7 business days/);
  });

  test('a 202 from Sent leaves the tenant provisioning and skips the readiness call', async () => {
    const h = await createHarness();
    h.sent.profileComplete = false;
    const res = await h.createTenant();
    assert.equal(res.status, 201);
    assert.equal(res.body.tenant.status, 'provisioning');
    assert.equal(res.body.tenant.profileId, 'prof-1');
    assert.equal(h.sent.of('channels').length, 0);
  });

  test('a failed first readiness check leaves the tenant provisioning without failing the request', async () => {
    const h = await createHarness();
    h.sent.failAlways('channels', sentError(500, 'INTERNAL_001', 'down'));
    const res = await h.createTenant();
    assert.equal(res.status, 201);
    assert.equal(res.body.tenant.status, 'provisioning');
  });
});

describe('validation and duplicates never reach Sent', () => {
  const valid = { name: 'Maple Street Dental', shortName: 'Maple', ownerEmail: 'a@example.com', inheritCompliance: true, billing: 'organization' };
  const cases: [string, Record<string, unknown>][] = [
    ['a one character name', { name: 'M' }],
    ['a name over 40 characters', { name: 'M'.repeat(41) }],
    ['a short name under 3 characters', { shortName: 'Ma' }],
    ['a short name over 11 characters', { shortName: 'Maple Street' }],
    ['a short name with punctuation', { shortName: 'Maple-St' }],
    ['a short name of only digits', { shortName: '12345' }],
    ['an email without a domain', { ownerEmail: 'owner@' }],
    ['an email with a space', { ownerEmail: 'own er@example.com' }],
    ['a missing inheritCompliance flag', { inheritCompliance: 'yes' }],
    ['an unknown billing mode', { billing: 'card' }],
  ];
  for (const [label, patch] of cases) {
    test(`rejects ${label} with 400`, async () => {
      const h = await createHarness();
      const operator = await h.signInOperator();
      const res = await operator.call('POST', '/api/operator/tenants', { ...valid, ...patch });
      assert.equal(res.status, 400);
      assert.ok(res.body.error.length > 10);
      assert.equal(h.sent.calls.length, 0);
    });
  }

  test('a duplicate business name, ignoring case and spacing, answers 409 name_taken', async () => {
    const h = await createHarness();
    await h.createTenant({ name: 'Maple Street Dental' });
    const callsBefore = h.sent.calls.length;
    const res = await h.createTenant({ name: '  maple   STREET dental ', shortName: 'Other', email: 'x@example.com' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'name_taken');
    assert.equal(h.sent.calls.length, callsBefore);
  });

  test('a duplicate short name answers 409 short_name_taken and Sent is not called again', async () => {
    const h = await createHarness();
    await h.createTenant({ shortName: 'Maple' });
    const callsBefore = h.sent.calls.length;
    const res = await h.createTenant({ name: 'Another Dental', shortName: 'MAPLE', email: 'x@example.com' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'short_name_taken');
    assert.equal(h.sent.calls.length, callsBefore);
  });

  test('a duplicate owner email answers 409 email_taken', async () => {
    const h = await createHarness();
    await h.createTenant({ email: 'owner@example.com' });
    const callsBefore = h.sent.calls.length;
    const res = await h.createTenant({ name: 'Another Dental', shortName: 'Another', email: 'OWNER@example.com' });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'email_taken');
    assert.equal(h.sent.calls.length, callsBefore);
  });

  test('a rejected duplicate leaves no extra tenant behind', async () => {
    const h = await createHarness();
    await h.createTenant({ name: 'Maple Street Dental' });
    await h.createTenant({ name: 'Maple Street Dental', shortName: 'Other', email: 'x@example.com' });
    assert.equal((await h.store.listTenants()).length, 1);
  });
});

describe('when Sent fails', () => {
  test('the tenant stays visible as failed, with no profile id, and the answer is 502 with the explained error', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(400, 'VALIDATION_001', 'short_name is taken'));
    const res = await h.createTenant();
    assert.equal(res.status, 502);
    assert.match(res.body.error, /Sent rejected the request: short_name is taken/);
    assert.equal(res.body.tenant.status, 'failed');
    assert.equal(res.body.tenant.profileId, null);
    assert.equal(res.body.tenant.statusDetail, res.body.error);
    const operator = await h.signInOperator();
    const list = await operator.call('GET', '/api/operator/tenants');
    assert.equal(list.body.tenants.length, 1);
    assert.equal(list.body.tenants[0].status, 'failed');
    assert.equal(list.body.tenants[0].profileId, null);
    assert.equal(list.body.totals.failed, 1);
  });

  test('the detail shows the failure reason', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(500, 'INTERNAL_001', 'unavailable'));
    const failed = await h.createTenant();
    const operator = await h.signInOperator();
    const detail = await operator.call('GET', `/api/operator/tenants/${failed.body.tenant.id}`);
    assert.equal(detail.body.failureReason, failed.body.error);
  });

  test('an organization that is not onboarded gets a clear message and fix', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(403, 'AUTH_005', 'Organization is not onboarded'));
    const res = await h.createTenant();
    assert.equal(res.status, 502);
    assert.equal(res.body.code, 'AUTH_005');
    assert.match(res.body.error, /onboarded/);
    assert.match(res.body.fix, /KYC and add a payment method/);
  });

  test('retry creates the profile with a new idempotency key', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(500, 'INTERNAL_001', 'unavailable'));
    const failed = await h.createTenant();
    const id = failed.body.tenant.id as string;
    const operator = await h.signInOperator();
    const retry = await operator.call('POST', `/api/operator/tenants/${id}/retry`, {});
    assert.equal(retry.status, 200);
    assert.equal(retry.body.tenant.status, 'ready');
    assert.equal(retry.body.tenant.profileId, 'prof-1');
    assert.deepEqual(
      h.sent.of('createProfile').map((c) => c.idempotencyKey),
      [`tenant-${id}-create-1`, `tenant-${id}-create-2`],
    );
  });

  test('a retry that fails again keeps the tenant failed and counts the attempt', async () => {
    const h = await createHarness();
    h.sent.failAlways('createProfile', sentError(500, 'INTERNAL_001', 'unavailable'));
    const failed = await h.createTenant();
    const id = failed.body.tenant.id as string;
    const operator = await h.signInOperator();
    const retry = await operator.call('POST', `/api/operator/tenants/${id}/retry`, {});
    assert.equal(retry.status, 502);
    assert.equal(retry.body.tenant.status, 'failed');
    assert.equal(h.sent.of('createProfile')[1]?.idempotencyKey, `tenant-${id}-create-2`);
  });

  test('retry answers 409 for a tenant that is not failed', async () => {
    const h = await createHarness();
    const created = await h.createTenant();
    const operator = await h.signInOperator();
    const retry = await operator.call('POST', `/api/operator/tenants/${created.body.tenant.id}/retry`, {});
    assert.equal(retry.status, 409);
    assert.equal(h.sent.of('createProfile').length, 1);
  });

  test('retry answers 404 for an unknown tenant', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('POST', '/api/operator/tenants/missing/retry', {})).status, 404);
  });

  test('two retries at once cannot create two profiles', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(500, 'INTERNAL_001', 'unavailable'));
    const failed = await h.createTenant();
    const id = failed.body.tenant.id as string;
    const operator = await h.signInOperator();
    const gate = h.sent.gate('createProfile');
    const first = operator.call('POST', `/api/operator/tenants/${id}/retry`, {});
    await gate.entered;
    const second = await operator.call('POST', `/api/operator/tenants/${id}/retry`, {});
    assert.equal(second.status, 409);
    gate.release();
    assert.equal((await first).status, 200);
    assert.equal(h.sent.of('createProfile').length, 2);
  });
});

describe('compensation', () => {
  test('when saving the profile id fails, the Sent profile is deleted again', async () => {
    const h = await createHarness();
    h.store.setTenantProfile = async () => {
      throw new Error('disk full');
    };
    const res = await h.createTenant();
    assert.equal(res.status, 500);
    assert.equal(res.body.tenant.status, 'failed');
    assert.equal(res.body.tenant.profileId, null);
    assert.match(res.body.error, /removed again/);
    assert.deepEqual(h.sent.of('deleteProfile').map((c) => c.input), [{ profileId: 'prof-1' }]);
    assert.equal(h.sent.profiles.get('prof-1')?.deleted, true);
  });

  test('when the compensation also fails, the tenant is failed and the profile id is in the reason', async () => {
    const h = await createHarness();
    h.store.setTenantProfile = async () => {
      throw new Error('disk full');
    };
    h.sent.failNext('deleteProfile', sentError(500, 'INTERNAL_001', 'unavailable'));
    const res = await h.createTenant();
    assert.equal(res.status, 500);
    assert.equal(res.body.tenant.status, 'failed');
    assert.equal(res.body.tenant.profileId, null);
    assert.match(res.body.error, /prof-1/);
    assert.match(res.body.error, /by hand/);
    const [row] = await h.store.listTenants();
    assert.equal(row?.profileId, null);
    assert.match(row?.failureReason ?? '', /prof-1/);
  });
});

describe('deleting a tenant', () => {
  test('deletes the Sent profile first and then the tenant with everything it owns', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100222' });
    await h.sendText(tenant);
    const operator = await h.signInOperator();
    const res = await operator.call('DELETE', `/api/operator/tenants/${tenant.id}`);
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, profileDeleted: true, message: 'The tenant and its Sent profile were deleted.' });
    assert.deepEqual(h.sent.of('deleteProfile').map((c) => c.input), [{ profileId: tenant.profileId }]);
    assert.equal(await h.store.getTenant(tenant.id), undefined);
    assert.equal((await rawRows(h.store, 'SELECT id FROM messages')).length, 0);
    assert.equal((await rawRows(h.store, 'SELECT id FROM contacts')).length, 0);
    assert.equal((await rawRows(h.store, 'SELECT id FROM tenant_users')).length, 0);
    assert.equal((await operator.call('GET', `/api/operator/tenants/${tenant.id}`)).status, 404);
  });

  test('when Sent refuses, the tenant is kept and the answer is 502 with the explained error', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.sent.failNext('deleteProfile', sentError(409, 'BUSINESS_100', 'Profile has an open balance'));
    const operator = await h.signInOperator();
    const res = await operator.call('DELETE', `/api/operator/tenants/${tenant.id}`);
    assert.equal(res.status, 502);
    assert.match(res.body.error, /Sent returned an error: Profile has an open balance/);
    assert.ok(await h.store.getTenant(tenant.id));
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 200);
  });

  test('a failed tenant with no profile is deleted without calling Sent', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile', sentError(500, 'INTERNAL_001', 'unavailable'));
    const failed = await h.createTenant();
    const operator = await h.signInOperator();
    const res = await operator.call('DELETE', `/api/operator/tenants/${failed.body.tenant.id}`);
    assert.equal(res.status, 200);
    assert.equal(h.sent.of('deleteProfile').length, 0);
    assert.equal((await h.store.listTenants()).length, 0);
  });

  test('deleting an unknown tenant answers 404', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    assert.equal((await operator.call('DELETE', '/api/operator/tenants/missing')).status, 404);
    assert.equal(h.sent.calls.length, 0);
  });

  test('the owner session ends at once when the tenant is deleted', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const operator = await h.signInOperator();
    await operator.call('DELETE', `/api/operator/tenants/${tenant.id}`);
    assert.equal((await tenant.call('GET', '/api/tenant/me')).status, 401);
    assert.equal((await tenant.call('GET', '/api/tenant/contacts')).status, 401);
  });
});
