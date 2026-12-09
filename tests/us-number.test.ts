import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { US_NUMBER_NEEDS_REGISTRATION, validateUsNumber } from '../lib/client/validate';
import { ApiError } from '../src/errors';
import { computeReadiness } from '../src/readiness';
import { parseNewTenant } from '../src/tenants';
import type { CreateProfileInput } from '../src/sent';
import { createHarness, type Harness, noSenderChannels, sentError, START, usMarket } from './helpers';
import { rawRows } from './store-open';

const valid = { name: 'Maple Street Dental', shortName: 'Maple', ownerEmail: 'owner@example.com', inheritCompliance: true, billing: 'organization' };

const refusal = (message: string) => (err: unknown) => err instanceof ApiError && err.status === 400 && err.message === message;

// FakeSent records the input of every createProfile call as unknown, and the app always passes a CreateProfileInput.
const createdWith = (h: Harness): CreateProfileInput[] => h.sent.of('createProfile').map((call) => call.input as CreateProfileInput);

const SENTENCE = "A US number needs the organization's brand and campaign. Turn on the organization's registration or leave the US number off.";

describe('parseNewTenant and usNumber', () => {
  test('an absent usNumber is false', () => {
    assert.equal(parseNewTenant({ ...valid }).usNumber, false);
  });

  test('an undefined usNumber is false', () => {
    assert.equal(parseNewTenant({ ...valid, usNumber: undefined }).usNumber, false);
  });

  test('usNumber true with the organization registration is true', () => {
    assert.equal(parseNewTenant({ ...valid, usNumber: true }).usNumber, true);
  });

  test('usNumber false with the organization registration is false', () => {
    assert.equal(parseNewTenant({ ...valid, usNumber: false }).usNumber, false);
  });

  test('usNumber false with the tenant own registration is false', () => {
    const parsed = parseNewTenant({ ...valid, inheritCompliance: false, usNumber: false });
    assert.equal(parsed.usNumber, false);
    assert.equal(parsed.inheritCompliance, false);
  });

  test('an absent usNumber with the tenant own registration is allowed', () => {
    assert.equal(parseNewTenant({ ...valid, inheritCompliance: false }).usNumber, false);
  });

  test('usNumber true without the organization registration is a 400 with the plain sentence', () => {
    assert.throws(() => parseNewTenant({ ...valid, inheritCompliance: false, usNumber: true }), refusal(SENTENCE));
  });

  test('the sentence is the shared constant', () => {
    assert.equal(US_NUMBER_NEEDS_REGISTRATION, SENTENCE);
  });

  for (const value of ['yes', 'true', 1, 0, null, {}, []]) {
    test(`usNumber ${JSON.stringify(value)} is a 400`, () => {
      assert.throws(() => parseNewTenant({ ...valid, usNumber: value }), refusal('usNumber must be true or false.'));
    });
  }

  test('the other fields are checked before the number', () => {
    assert.throws(() => parseNewTenant({ ...valid, inheritCompliance: 'yes', usNumber: true }), refusal('inheritCompliance must be true or false.'));
  });

  test('the rest of the parsed tenant is unchanged', () => {
    assert.deepEqual(parseNewTenant({ ...valid, usNumber: true }), {
      name: 'Maple Street Dental',
      shortName: 'Maple',
      ownerEmail: 'owner@example.com',
      inheritCompliance: true,
      usNumber: true,
      billing: 'organization',
      existingProfileId: null,
    });
  });
});

describe('the client check matches the API', () => {
  test('a number with the organization registration is fine', () => {
    assert.equal(validateUsNumber({ inheritCompliance: true, usNumber: true }), null);
  });

  test('no number is fine with either registration', () => {
    assert.equal(validateUsNumber({ inheritCompliance: true, usNumber: false }), null);
    assert.equal(validateUsNumber({ inheritCompliance: false, usNumber: false }), null);
  });

  test('a number with the tenant own registration gives the same sentence as the API', () => {
    assert.equal(validateUsNumber({ inheritCompliance: false, usNumber: true }), SENTENCE);
  });

  test('every combination agrees with parseNewTenant', () => {
    for (const inheritCompliance of [true, false]) {
      for (const usNumber of [true, false]) {
        const client = validateUsNumber({ inheritCompliance, usNumber });
        let server: string | null = null;
        try {
          parseNewTenant({ ...valid, inheritCompliance, usNumber });
        } catch (err) {
          server = err instanceof Error ? err.message : String(err);
        }
        assert.equal(client, server, `inherit ${inheritCompliance}, number ${usNumber}`);
      }
    }
  });
});

describe('creating a tenant with a US number', () => {
  test('a tenant created with a number is stored and returned with usNumber true', async () => {
    const h = await createHarness();
    const res = await h.createTenant({ usNumber: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.tenant.usNumber, true);
    const [row] = await rawRows<{ us_number: number }>(h.store, 'SELECT us_number FROM tenants');
    assert.equal(Number(row?.us_number), 1);
    assert.equal((await h.store.getTenant(res.body.tenant.id))?.usNumber, true);
  });

  test('a tenant created without the field has usNumber false', async () => {
    const h = await createHarness();
    const res = await h.createTenant();
    assert.equal(res.body.tenant.usNumber, false);
    assert.equal((await h.store.getTenant(res.body.tenant.id))?.usNumber, false);
  });

  test('the request to Sent carries usNumber true and the inherited registration', async () => {
    const h = await createHarness();
    await h.createTenant({ usNumber: true });
    const [input] = createdWith(h);
    assert.equal(input?.usNumber, true);
    assert.equal(input?.inheritCompliance, true);
  });

  test('the request to Sent carries usNumber false by default', async () => {
    const h = await createHarness();
    await h.createTenant();
    assert.equal(createdWith(h)[0]?.usNumber, false);
  });

  test('the idempotency key stays per attempt', async () => {
    const h = await createHarness();
    const res = await h.createTenant({ usNumber: true });
    assert.equal(h.sent.of('createProfile')[0]?.idempotencyKey, `tenant-${res.body.tenant.id}-create-1`);
  });

  test('a number with the tenant own registration is a 400 and never reaches Sent', async () => {
    const h = await createHarness();
    const res = await h.createTenant({ usNumber: true, inheritCompliance: false });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, SENTENCE);
    assert.equal(h.sent.calls.length, 0);
    assert.equal((await h.store.listTenants()).length, 0);
  });

  test('a usNumber that is not a boolean is a 400', async () => {
    const h = await createHarness();
    const operator = await h.signInOperator();
    const res = await operator.call('POST', '/api/operator/tenants', { ...valid, usNumber: 'yes' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'usNumber must be true or false.');
    assert.equal(h.sent.calls.length, 0);
  });

  test('the list, the detail and the refresh all carry usNumber', async () => {
    const h = await createHarness();
    const created = await h.createTenant({ usNumber: true });
    const id = created.body.tenant.id as string;
    const operator = await h.signInOperator();
    const list = await operator.call('GET', '/api/operator/tenants');
    assert.equal(list.body.tenants.find((t: { id: string }) => t.id === id).usNumber, true);
    assert.equal((await operator.call('GET', `/api/operator/tenants/${id}`)).body.usNumber, true);
    assert.equal((await operator.call('POST', `/api/operator/tenants/${id}/refresh`, {})).body.tenant.usNumber, true);
  });

  test('a tenant without a number shows false in the list and the detail', async () => {
    const h = await createHarness();
    const created = await h.createTenant();
    const id = created.body.tenant.id as string;
    const operator = await h.signInOperator();
    assert.equal((await operator.call('GET', '/api/operator/tenants')).body.tenants[0].usNumber, false);
    assert.equal((await operator.call('GET', `/api/operator/tenants/${id}`)).body.usNumber, false);
  });

  test('a failed create keeps the choice, and the retry asks Sent for the number again with a new key', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile');
    const failed = await h.createTenant({ usNumber: true });
    assert.equal(failed.status, 502);
    assert.equal(failed.body.tenant.usNumber, true);
    const id = failed.body.tenant.id as string;
    const operator = await h.signInOperator();
    const retried = await operator.call('POST', `/api/operator/tenants/${id}/retry`, {});
    assert.equal(retried.status, 200);
    const calls = h.sent.of('createProfile');
    assert.equal(calls.length, 2);
    assert.deepEqual(createdWith(h).map((input) => input.usNumber), [true, true]);
    assert.deepEqual(calls.map((c) => c.idempotencyKey), [`tenant-${id}-create-1`, `tenant-${id}-create-2`]);
  });

  test('deleting the tenant deletes the Sent profile first and then the tenant', async () => {
    const h = await createHarness();
    const created = await h.createTenant({ usNumber: true });
    const id = created.body.tenant.id as string;
    const operator = await h.signInOperator();
    const res = await operator.call('DELETE', `/api/operator/tenants/${id}`);
    assert.equal(res.status, 200);
    assert.deepEqual(h.sent.of('deleteProfile').map((c) => c.input), [{ profileId: 'prof-1' }]);
    assert.equal(await h.store.getTenant(id), undefined);
  });

  test('when Sent cannot delete the profile the tenant and its number choice are kept', async () => {
    const h = await createHarness();
    const created = await h.createTenant({ usNumber: true });
    const id = created.body.tenant.id as string;
    h.sent.failNext('deleteProfile', sentError(500, 'INTERNAL_001', 'down'));
    const operator = await h.signInOperator();
    const res = await operator.call('DELETE', `/api/operator/tenants/${id}`);
    assert.equal(res.status, 502);
    assert.equal((await h.store.getTenant(id))?.usNumber, true);
  });
});

describe('a number that Sent is still provisioning', () => {
  const provisioning = () => ({ sms: [usMarket({ status: 'PROVISIONING', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] });

  test('a 202 leaves the tenant provisioning with usNumber true and no readiness call', async () => {
    const h = await createHarness();
    h.sent.profileComplete = false;
    const res = await h.createTenant({ usNumber: true });
    assert.equal(res.status, 201);
    assert.equal(res.body.tenant.status, 'provisioning');
    assert.equal(res.body.tenant.usNumber, true);
    assert.equal(h.sent.of('channels').length, 0);
  });

  test('the first readiness shows the sender as pending with the 10DLC note', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = provisioning();
    const res = await h.createTenant({ usNumber: true });
    assert.equal(res.body.tenant.status, 'needs_attention');
    const operator = await h.signInOperator();
    const detail = await operator.call('GET', `/api/operator/tenants/${res.body.tenant.id}`);
    const sender = detail.body.readiness.items.find((i: { id: string }) => i.id === 'sender');
    assert.equal(sender.state, 'pending');
    assert.match(sender.detail, /PROVISIONING/);
    assert.match(sender.detail, /1 to 7 business days/);
    assert.equal(detail.body.readiness.canSendHome, false);
  });

  test('the pending status explains that nothing needs to be done', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = provisioning();
    const res = await h.createTenant({ usNumber: true });
    assert.match(res.body.tenant.statusDetail, /No action is needed/);
  });

  test('a refresh after Sent activates the number makes the tenant ready', async () => {
    const h = await createHarness();
    h.sent.profileComplete = false;
    const res = await h.createTenant({ usNumber: true });
    const id = res.body.tenant.id as string;
    const operator = await h.signInOperator();

    h.sent.channelStates.set('prof-1', provisioning());
    const first = await operator.call('POST', `/api/operator/tenants/${id}/refresh`, {});
    assert.equal(first.body.tenant.status, 'needs_attention');
    assert.equal(first.body.readiness.canSendHome, false);

    h.sent.channelStates.set('prof-1', { sms: [usMarket()] });
    const second = await operator.call('POST', `/api/operator/tenants/${id}/refresh`, {});
    assert.equal(second.body.tenant.status, 'ready');
    assert.equal(second.body.readiness.canSendHome, true);
    assert.equal((await h.store.getTenant(id))?.status, 'ready');
  });

  test('the number never changes after the status moves', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = provisioning();
    const res = await h.createTenant({ usNumber: true });
    h.sent.channelStates.set('prof-1', { sms: [usMarket()] });
    const operator = await h.signInOperator();
    await operator.call('POST', `/api/operator/tenants/${res.body.tenant.id}/refresh`, {});
    assert.equal((await h.store.getTenant(res.body.tenant.id))?.usNumber, true);
  });

  test('a requested number that never appears still reads as no sender', async () => {
    const h = await createHarness();
    h.sent.defaultChannels = noSenderChannels();
    const res = await h.createTenant({ usNumber: true });
    assert.equal(res.body.tenant.status, 'needs_attention');
    assert.match(res.body.tenant.statusDetail, /Add a sender/);
  });
});

describe('the readiness of a provisioning and then active market', () => {
  const options = { homeCountry: 'US', inheritCompliance: true, now: new Date(START), templates: [] };
  const senderOf = (state: Parameters<typeof computeReadiness>[0]) => computeReadiness(state, options).items.find((i) => i.id === 'sender');

  test('a PROVISIONING market with a PROVISIONING number is a pending sender', () => {
    const sender = senderOf({ sms: [usMarket({ status: 'PROVISIONING', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] });
    assert.equal(sender?.state, 'pending');
    assert.match(sender?.detail ?? '', /TEN_DLC sender for US is not active yet \(PROVISIONING\)/);
    assert.match(sender?.detail ?? '', /1 to 7 business days/);
    assert.match(sender?.fix ?? '', /No action is needed/);
  });

  test('a PROVISIONING market cannot send home', () => {
    assert.equal(computeReadiness({ sms: [usMarket({ status: 'PROVISIONING', numbers: [] })] }, options).canSendHome, false);
  });

  test('a PENDING_REVIEW market is pending too', () => {
    assert.equal(senderOf({ sms: [usMarket({ status: 'PENDING_REVIEW', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] })?.state, 'pending');
  });

  test('a market with status ACTIVE and an ACTIVE number can send home', () => {
    const readiness = computeReadiness({ sms: [usMarket({ status: 'ACTIVE', numbers: [{ sender_value: '+15550100001', status: 'ACTIVE' }] })] }, options);
    assert.equal(readiness.canSendHome, true);
    assert.equal(readiness.items.find((i) => i.id === 'sender')?.state, 'done');
  });

  test('an ACTIVE market whose only number is still PROVISIONING is pending, not blocked', () => {
    const sender = senderOf({ sms: [usMarket({ status: 'ACTIVE', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] });
    assert.equal(sender?.state, 'pending');
    assert.match(sender?.detail ?? '', /not active yet/);
  });

  test('an ACTIVE market with one active and one provisioning number can send', () => {
    const readiness = computeReadiness(
      { sms: [usMarket({ status: 'ACTIVE', numbers: [{ sender_value: '+15550100001', status: 'ACTIVE' }, { sender_value: null, status: 'PROVISIONING' }] })] },
      options,
    );
    assert.equal(readiness.canSendHome, true);
  });

  test('the summary of the market lists the status and the number count', () => {
    const readiness = computeReadiness({ sms: [usMarket({ status: 'PROVISIONING', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] }, options);
    assert.deepEqual(readiness.senders, [{ country: 'US', numberType: 'TEN_DLC', status: 'PROVISIONING', numbers: 1 }]);
  });

  test('going from provisioning to active flips canSendHome and nothing else about the profile item', () => {
    const before = computeReadiness({ sms: [usMarket({ status: 'PROVISIONING', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] }, options);
    const after = computeReadiness({ sms: [usMarket()] }, options);
    assert.equal(before.canSendHome, false);
    assert.equal(after.canSendHome, true);
    assert.deepEqual(before.items.find((i) => i.id === 'profile'), after.items.find((i) => i.id === 'profile'));
  });

  test('a ready market is chosen over a provisioning one for the same country', () => {
    const readiness = computeReadiness({ sms: [usMarket({ status: 'PROVISIONING', numbers: [] }), usMarket()] }, options);
    assert.equal(readiness.canSendHome, true);
  });

  test('a provisioning market is chosen over a blocked one', () => {
    const sender = senderOf({ sms: [usMarket({ status: 'ACTION_NEEDED', numbers: [] }), usMarket({ status: 'PROVISIONING', numbers: [{ sender_value: null, status: 'PROVISIONING' }] })] });
    assert.equal(sender?.state, 'pending');
  });
});
