import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { describe, test, type TestContext } from 'node:test';
import SentDm from '@sentdm/sentdm';
import { DEFAULT_SENDER_ACTIVATION_MS, createMockSent, type MockSentOptions, start, USAGE } from '../scripts/mock-sent';
import { computeReadiness } from '../src/readiness';
import { createSent } from '../src/sent';
import { type Body, ORG_KEY, START } from './helpers';

const US_PHONE = '+15550100123';
const INHERIT = { brand: { inherit: true }, campaign: { inherit: true } };
const US_MARKET = { country: 'US', number_type: 'TEN_DLC' } as const;

// The mock with a clock the test moves by hand, so a number becomes active without waiting.
async function startMock(t: TestContext, options: MockSentOptions = {}) {
  const clock = { ms: START };
  const mock = createMockSent({ delayMs: 0, templateApprovalMs: 0, now: () => clock.ms, ...options });
  const { url } = await mock.listen(0);
  t.after(() => mock.close());
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: url, maxRetries: 0 });
  return { mock, url, client, clock, sent: createSent({ sandbox: false }, client) };
}

const profileInput = (over: Record<string, string | boolean> = {}) => ({
  name: 'Maple Street Dental',
  shortName: 'MapleDental',
  inheritCompliance: true,
  usNumber: true,
  billing: 'organization' as const,
  idempotencyKey: 'tenant-t1-create-1',
  ...over,
});

const createRaw = (client: SentDm, over: Record<string, unknown> = {}) =>
  client.senderProfiles.create({ name: 'Maple Street Dental', short_name: 'MapleDental', compliance: INHERIT, channels: { sms: US_MARKET }, ...over }).withResponse();

async function refused(work: Promise<unknown>): Promise<Body> {
  try {
    await work;
  } catch (err) {
    assert.ok(err instanceof SentDm.BadRequestError, `expected a 400, got ${String(err)}`);
    return err.error;
  }
  throw new Error('expected the request to be refused');
}

const channelsOf = async (client: SentDm, profileId: string) => (await client.channels.list({ 'x-profile-id': profileId })).data?.sms ?? [];

describe('the mock honors a US number request', () => {
  test('the activation default is 3000 ms', () => {
    assert.equal(DEFAULT_SENDER_ACTIVATION_MS, 3000);
  });

  test('a create with a number answers 202 while it provisions', async (t) => {
    const { client } = await startMock(t);
    const { response } = await createRaw(client);
    assert.equal(response.status, 202);
  });

  test('the create answer still has the profile id', async (t) => {
    const { client, mock } = await startMock(t);
    const { data } = await createRaw(client);
    assert.ok(data.data?.id);
    assert.ok(mock.profiles.has(data.data?.id ?? ''));
  });

  test('the SDK wrapper reports the 202 as not complete', async (t) => {
    const { sent } = await startMock(t);
    const created = await sent.organization.createProfile(profileInput());
    assert.equal(created.complete, false);
  });

  test('GET /v3/channels shows a US TEN_DLC market that is PROVISIONING', async (t) => {
    const { client, sent } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    const [market, ...rest] = await channelsOf(client, profileId);
    assert.equal(rest.length, 0);
    assert.equal(market?.country, 'US');
    assert.equal(market?.number_type, 'TEN_DLC');
    assert.equal(market?.status, 'PROVISIONING');
  });

  test('the market holds exactly one number and it is PROVISIONING', async (t) => {
    const { client, sent } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    const [market] = await channelsOf(client, profileId);
    assert.equal(market?.numbers?.length, 1);
    assert.equal(market?.numbers?.[0]?.status, 'PROVISIONING');
  });

  test('one millisecond before the activation time the market still reads PROVISIONING', async (t) => {
    const { client, sent, clock } = await startMock(t, { senderActivationMs: 3000 });
    const { profileId } = await sent.organization.createProfile(profileInput());
    clock.ms += 2999;
    const [market] = await channelsOf(client, profileId);
    assert.equal(market?.status, 'PROVISIONING');
  });

  test('at the activation time the market and its number read ACTIVE', async (t) => {
    const { client, sent, clock } = await startMock(t, { senderActivationMs: 3000 });
    const { profileId } = await sent.organization.createProfile(profileInput());
    clock.ms += 3000;
    const [market] = await channelsOf(client, profileId);
    assert.equal(market?.status, 'ACTIVE');
    assert.equal(market?.numbers?.[0]?.status, 'ACTIVE');
    assert.match(market?.numbers?.[0]?.sender_value ?? '', /^\+1555010\d{4}$/);
  });

  test('a custom activation time is followed', async (t) => {
    const { client, sent, clock } = await startMock(t, { senderActivationMs: 10 });
    const { profileId } = await sent.organization.createProfile(profileInput());
    assert.equal((await channelsOf(client, profileId))[0]?.status, 'PROVISIONING');
    clock.ms += 10;
    assert.equal((await channelsOf(client, profileId))[0]?.status, 'ACTIVE');
  });

  test('zero activates the number at once and the create answers 201', async (t) => {
    const { client, sent } = await startMock(t, { senderActivationMs: 0 });
    const created = await sent.organization.createProfile(profileInput());
    assert.equal(created.complete, true);
    const [market] = await channelsOf(client, created.profileId);
    assert.equal(market?.status, 'ACTIVE');
    assert.equal(market?.numbers?.[0]?.status, 'ACTIVE');
  });

  test('GET /v3/sender-profiles/:id shows the same market', async (t) => {
    const { client, sent, clock } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    assert.equal((await client.senderProfiles.retrieve(profileId)).data?.channels?.sms?.[0]?.status, 'PROVISIONING');
    clock.ms += DEFAULT_SENDER_ACTIVATION_MS;
    assert.equal((await client.senderProfiles.retrieve(profileId)).data?.channels?.sms?.[0]?.status, 'ACTIVE');
  });

  test('a profile created without a number has no market and the create answers 201', async (t) => {
    const { client, sent } = await startMock(t);
    const created = await sent.organization.createProfile(profileInput({ usNumber: false }));
    assert.equal(created.complete, true);
    assert.deepEqual(await channelsOf(client, created.profileId), []);
  });

  test('a replayed idempotency key returns the same profile and creates no second number', async (t) => {
    const { client, mock } = await startMock(t);
    const first = await client.senderProfiles.create({ name: 'Maple Street Dental', short_name: 'MapleDental', compliance: INHERIT, channels: { sms: US_MARKET }, 'Idempotency-Key': 'k1' });
    const second = await client.senderProfiles.create({ name: 'Maple Street Dental', short_name: 'MapleDental', compliance: INHERIT, channels: { sms: US_MARKET }, 'Idempotency-Key': 'k1' });
    assert.equal(first.data?.id, second.data?.id);
    assert.equal(mock.profiles.size, 1);
    const [profile] = [...mock.profiles.values()];
    assert.equal(profile?.markets.get('US')?.numbers.length, 1);
  });

  test('a new key for the same tenant creates a second profile with its own number', async (t) => {
    const { client, sent } = await startMock(t);
    const a = await sent.organization.createProfile(profileInput({ idempotencyKey: 'tenant-t1-create-1' }));
    const b = await sent.organization.createProfile(profileInput({ idempotencyKey: 'tenant-t1-create-2', name: 'Lakeside Fitness', shortName: 'Lakeside' }));
    assert.notEqual(a.profileId, b.profileId);
    const numberA = (await channelsOf(client, a.profileId))[0]?.numbers?.[0]?.sender_value;
    const numberB = (await channelsOf(client, b.profileId))[0]?.numbers?.[0]?.sender_value;
    assert.ok(numberA && numberB && numberA !== numberB);
  });

  test('each profile sees only its own market', async (t) => {
    const { client, sent } = await startMock(t);
    const withNumber = await sent.organization.createProfile(profileInput());
    const without = await sent.organization.createProfile(profileInput({ usNumber: false, name: 'Harbor Realty', shortName: 'Harbor', idempotencyKey: 'other' }));
    assert.equal((await channelsOf(client, withNumber.profileId)).length, 1);
    assert.equal((await channelsOf(client, without.profileId)).length, 0);
  });
});

describe('the mock refuses a number request that Sent would refuse', () => {
  test('without compliance the create answers 400 and names the brand', async (t) => {
    const { client } = await startMock(t);
    const body = await refused(createRaw(client, { compliance: undefined }));
    assert.match(JSON.stringify(body), /brand is required/);
  });

  test('through the app layer, inheritCompliance false with a number answers 400', async (t) => {
    const { sent } = await startMock(t);
    await assert.rejects(sent.organization.createProfile(profileInput({ inheritCompliance: false })), SentDm.BadRequestError);
  });

  test('with only the brand inherited the create answers 400', async (t) => {
    const { client } = await startMock(t);
    await refused(createRaw(client, { compliance: { brand: { inherit: true } } }));
  });

  test('with only the campaign inherited the create answers 400', async (t) => {
    const { client } = await startMock(t);
    await refused(createRaw(client, { compliance: { campaign: { inherit: true } } }));
  });

  test('the 400 uses the validation envelope with details', async (t) => {
    const { client } = await startMock(t);
    const body = await refused(createRaw(client, { compliance: undefined }));
    assert.equal(body.error.code, 'VALIDATION_001');
    assert.ok(body.error.details['compliance.brand']);
  });

  test('a refused request creates no profile', async (t) => {
    const { client, mock } = await startMock(t);
    await refused(createRaw(client, { compliance: undefined }));
    assert.equal(mock.profiles.size, 0);
  });

  test('a market other than US TEN_DLC answers 400', async (t) => {
    const { client } = await startMock(t);
    await refused(createRaw(client, { channels: { sms: { country: 'CA', number_type: 'TEN_DLC' } } }));
    await refused(createRaw(client, { channels: { sms: { country: 'US', number_type: 'LOCAL' } } }));
  });

  test('a name error and a number error are reported together', async (t) => {
    const { client } = await startMock(t);
    const body = await refused(createRaw(client, { name: '', compliance: undefined }));
    assert.ok(body.error.details.name);
    assert.ok(body.error.details['compliance.brand']);
  });

  test('an empty channels object asks for no number and succeeds', async (t) => {
    const { client } = await startMock(t);
    const { response } = await createRaw(client, { channels: {}, compliance: undefined });
    assert.equal(response.status, 201);
  });
});

describe('a requested number and the readiness', () => {
  const readinessOf = async (client: SentDm, profileId: string) =>
    computeReadiness((await client.channels.list({ 'x-profile-id': profileId })).data ?? {}, { homeCountry: 'US', inheritCompliance: true, now: new Date(START), templates: [] });

  test('the sender is pending while the number provisions', async (t) => {
    const { client, sent } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    const readiness = await readinessOf(client, profileId);
    const sender = readiness.items.find((item) => item.id === 'sender');
    assert.equal(sender?.state, 'pending');
    assert.equal(readiness.canSendHome, false);
    assert.match(sender?.detail ?? '', /1 to 7 business days/);
  });

  test('the sender is done once the number is active', async (t) => {
    const { client, sent, clock } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    clock.ms += DEFAULT_SENDER_ACTIVATION_MS;
    const readiness = await readinessOf(client, profileId);
    assert.equal(readiness.items.find((item) => item.id === 'sender')?.state, 'done');
    assert.equal(readiness.canSendHome, true);
    assert.equal(readiness.canReceiveReplies, true);
  });

  test('a text to a US phone fails with DELIVERY_003 before the number is active', async (t) => {
    const { client, sent, mock } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    await client.messages.send({ to: [US_PHONE], template: { name: 'Auto-Reply (HELP)', parameters: {} }, 'x-profile-id': profileId });
    await mock.idle();
    assert.deepEqual([...mock.messages.values()].map((m) => m.status), ['FAILED']);
  });

  test('a text to a US phone is delivered once the number is active', async (t) => {
    const { client, sent, mock, clock } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput());
    clock.ms += DEFAULT_SENDER_ACTIVATION_MS;
    await client.messages.send({ to: [US_PHONE], template: { name: 'Auto-Reply (HELP)', parameters: {} }, 'x-profile-id': profileId });
    await mock.idle();
    assert.deepEqual([...mock.messages.values()].map((m) => m.status), ['DELIVERED']);
  });

  test('a profile without a number still fails with DELIVERY_003', async (t) => {
    const { client, sent, mock } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput({ usNumber: false }));
    await client.messages.send({ to: [US_PHONE], template: { name: 'Auto-Reply (HELP)', parameters: {} }, 'x-profile-id': profileId });
    await mock.idle();
    assert.deepEqual([...mock.messages.values()].map((m) => m.status), ['FAILED']);
  });
});

describe('the control route and the demo profiles still work', () => {
  test('the control route adds an active sender at once', async (t) => {
    const { client, sent, url } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput({ usNumber: false }));
    const res = await fetch(`${url}/__mock/profiles/${profileId}/sender`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country: 'US', numberType: 'TEN_DLC', status: 'ACTIVE' }) });
    assert.equal(res.status, 200);
    assert.equal((await channelsOf(client, profileId))[0]?.status, 'ACTIVE');
  });

  test('the control route can still set a market to PROVISIONING', async (t) => {
    const { client, sent, url, clock } = await startMock(t);
    const { profileId } = await sent.organization.createProfile(profileInput({ usNumber: false }));
    await fetch(`${url}/__mock/profiles/${profileId}/sender`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ country: 'US', numberType: 'TEN_DLC', status: 'PROVISIONING' }) });
    clock.ms += 10 * DEFAULT_SENDER_ACTIVATION_MS;
    assert.equal((await channelsOf(client, profileId))[0]?.status, 'PROVISIONING');
  });

  test('a demo profile with a sender stays ACTIVE', async (t) => {
    const { client, mock } = await startMock(t, { demoProfiles: true });
    const withSender = [...mock.profiles.values()].find((p) => p.markets.size > 0);
    assert.ok(withSender);
    assert.equal((await channelsOf(client, withSender.id))[0]?.status, 'ACTIVE');
  });
});

describe('start and the usage text', () => {
  test('the usage text documents MOCK_SENDER_ACTIVATION_MS and the channels block', () => {
    assert.match(USAGE, /MOCK_SENDER_ACTIVATION_MS/);
    assert.match(USAGE, /channels\.sms/);
    assert.match(USAGE, new RegExp(`default ${DEFAULT_SENDER_ACTIVATION_MS}`));
  });

  test('a value that is not a whole number of milliseconds stops the start', async () => {
    for (const value of ['abc', '-1', '4000000', '1.5']) {
      const lines: string[] = [];
      const result = await start([], { MOCK_SENT_PORT: '0', MOCK_SENDER_ACTIVATION_MS: value }, (line) => lines.push(line));
      assert.equal(result.code, 1, value);
      assert.match(lines.join('\n'), /MOCK_SENDER_ACTIVATION_MS must be a whole number/);
    }
  });

  test('the start message says how long a requested number stays provisioning', async (t) => {
    const fast: string[] = [];
    const first = await start([], { MOCK_SENT_PORT: '0', MOCK_SENDER_ACTIVATION_MS: '0' }, (line) => fast.push(line));
    assert.ok(first.mock);
    t.after(() => first.mock?.close());
    assert.match(fast.join('\n'), /A requested US number is active at once/);

    const slow: string[] = [];
    const second = await start([], { MOCK_SENT_PORT: '0' }, (line) => slow.push(line));
    assert.ok(second.mock);
    t.after(() => second.mock?.close());
    assert.match(slow.join('\n'), /A requested US number stays PROVISIONING for 3000 ms, then becomes ACTIVE/);
  });

  test('the started mock uses the configured activation time', async (t) => {
    const { mock } = await start([], { MOCK_SENT_PORT: '0', MOCK_SENDER_ACTIVATION_MS: '0' }, () => undefined);
    assert.ok(mock);
    t.after(() => mock.close());
    const client = new SentDm({ apiKey: ORG_KEY, baseURL: `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`, maxRetries: 0 });
    const created = await createSent({ sandbox: false }, client).organization.createProfile(profileInput());
    assert.equal(created.complete, true);
    assert.equal((await channelsOf(client, created.profileId))[0]?.status, 'ACTIVE');
  });
});
