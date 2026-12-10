import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, test, type TestContext } from 'node:test';
import SentDm from '@sentdm/sentdm';
import type { TemplateDefinition } from '@sentdm/sentdm/resources/templates';
import { DEMO_TEMPLATES, DEMO_TENANTS, reasonFor } from '../scripts/demo-data';
import { createMockSent, DEFAULT_TEMPLATE_APPROVAL_MS, type MockSentOptions, start, USAGE } from '../scripts/mock-sent';
import { createSent, type ProfileApi } from '../src/sent';
import { buildDefinition, createTemplates } from '../src/templates';
import { type Body, ORG_KEY, START, WEBHOOK_SECRET } from './helpers';

const US_PHONE = '+15550100123';
const REMINDER = 'Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.';
const VALUES = { customer_name: 'Emily', business_name: 'Maple Street Dental', visit_time: 'Friday at 3 pm' };
const RENDERED = 'Hi Emily, this is a reminder from Maple Street Dental about your visit on Friday at 3 pm. Please call us if you need to change it.';
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

interface Received {
  json: Body;
}

async function receiver(t: TestContext) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({ json: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"received":true}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { received, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

async function startMock(t: TestContext, options: MockSentOptions = {}) {
  const mock = createMockSent({ delayMs: 0, templateApprovalMs: 0, ...options });
  const { url } = await mock.listen(0);
  t.after(() => mock.close());
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: url, maxRetries: 0 });
  return { mock, url, client, sent: createSent({ sandbox: false }, client) };
}

const profileInput = (over: Record<string, string | boolean> = {}) => ({ name: 'Maple Street Dental', shortName: 'MapleDental', inheritCompliance: true, usNumber: false, billing: 'organization' as const, idempotencyKey: 'tenant-t1-create-1', ...over });

async function control(url: string, path: string, body: unknown) {
  return fetch(`${url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

const addSender = (url: string, profileId: string) => control(url, `/__mock/profiles/${profileId}/sender`, { country: 'US', numberType: 'TEN_DLC', status: 'ACTIVE' });
const markReplied = (url: string, profileId: string, phone: string) => control(url, `/__mock/profiles/${profileId}/replied`, { phone });
const setStatus = (url: string, profileId: string, templateId: string, status: string) => control(url, `/__mock/profiles/${profileId}/templates/${templateId}`, { status });

async function profile(t: TestContext, options: MockSentOptions = {}, withSender = true) {
  const env = await startMock(t, options);
  const { profileId } = await env.sent.organization.createProfile(profileInput());
  if (withSender) await addSender(env.url, profileId);
  return { ...env, profileId, api: env.sent.forProfile(profileId) };
}

const multiChannel = (template: string, variables: { id: number; name: string }[] = []): TemplateDefinition => ({
  definitionVersion: '1.0',
  body: { multiChannel: { type: 'text', template, variables: variables.map((v) => ({ ...v, type: 'variable', props: { variableType: 'text', sample: 'Sample' } as never })) } },
});

const reminderDefinition = () => buildDefinition({ name: 'appointment_reminder', body: REMINDER, variables: ['customer_name', 'business_name', 'visit_time'] });

const create = (api: ProfileApi, name: string, definition: TemplateDefinition, key = `key-${name}`) => api.createTemplate({ name, definition, idempotencyKey: key });

// The details of a 400 from the mock.
async function refused(work: Promise<unknown>): Promise<Body> {
  try {
    await work;
  } catch (err) {
    assert.ok(err instanceof SentDm.APIError);
    return err.error;
  }
  return assert.fail('expected the mock to refuse the request');
}

describe('mock Sent: the templates of a profile', () => {
  test('a new profile has the three Auto-Reply templates and they are approved', async (t) => {
    const { api } = await profile(t);
    const list = await api.listTemplates();
    assert.deepEqual(list.map((x) => x.name).sort(), ['Auto-Reply (HELP)', 'Auto-Reply (OPT_IN)', 'Auto-Reply (OPT_OUT)']);
    assert.ok(list.every((x) => x.status === 'APPROVED'));
  });

  test('the list uses the Sent envelope with pagination', async (t) => {
    const { client, profileId } = await profile(t);
    const body = await client.templates.list({ 'x-profile-id': profileId, page_size: 2 }).asResponse().then((r) => r.json() as Promise<Body>);
    assert.equal(body.success, true);
    assert.equal(body.data.templates.length, 2);
    assert.deepEqual(body.data.pagination, { page: 1, page_size: 2, total_count: 3, total_pages: 2, has_more: true });
    assert.equal(body.data.templates[0].customer_id, profileId);
    assert.ok(body.meta.request_id);
  });

  test('a list item carries the definition and the variable names', async (t) => {
    const { api } = await profile(t);
    await create(api, 'appointment_reminder', reminderDefinition());
    const item = (await api.listTemplates()).find((x) => x.name === 'appointment_reminder');
    assert.match(item?.body ?? '', /^Hi \{\{0:variable\}\}/);
    assert.deepEqual(item?.variables.map((v) => v.name), ['customer_name', 'business_name', 'visit_time']);
  });

  test('pages through the list', async (t) => {
    const { client, profileId } = await profile(t);
    const second = await client.templates.list({ 'x-profile-id': profileId, page: 2, page_size: 2 }).asResponse().then((r) => r.json() as Promise<Body>);
    assert.equal(second.data.templates.length, 1);
    assert.equal(second.data.pagination.has_more, false);
  });

  test('filters the list by status', async (t) => {
    const { api, client, profileId } = await profile(t, { templateApprovalMs: 60_000 });
    await create(api, 'appointment_reminder', reminderDefinition());
    const pending = await client.templates.list({ 'x-profile-id': profileId, status: 'PENDING' }).asResponse().then((r) => r.json() as Promise<Body>);
    assert.deepEqual(pending.data.templates.map((x: Body) => x.name), ['appointment_reminder']);
  });

  test('another profile sees none of them', async (t) => {
    const { sent, api } = await profile(t);
    await create(api, 'appointment_reminder', reminderDefinition());
    const other = (await sent.organization.createProfile(profileInput({ name: 'Lakeside Fitness', shortName: 'Lakeside', idempotencyKey: 'other' }))).profileId;
    const names = (await sent.forProfile(other).listTemplates()).map((x) => x.name);
    assert.ok(!names.includes('appointment_reminder'));
    assert.equal(names.length, 3);
  });

  test('an unknown profile is a 404 and so is a missing x-profile-id', async (t) => {
    const { client, sent } = await profile(t);
    await assert.rejects(sent.forProfile(UNKNOWN).listTemplates(), SentDm.NotFoundError);
    await assert.rejects(client.templates.list({}), SentDm.NotFoundError);
  });

  test('a call without an api key is refused', async (t) => {
    const { url, profileId } = await profile(t);
    const response = await fetch(`${url}/v3/templates`, { headers: { 'x-profile-id': profileId } });
    assert.equal(response.status, 401);
  });

  test('the demo profiles also have appointment_reminder and visit_confirmed, approved', async (t) => {
    const { sent, mock } = await startMock(t, { demoProfiles: true });
    assert.equal(mock.profiles.size, 3);
    for (const tenant of DEMO_TENANTS) {
      const list = await sent.forProfile(tenant.profileId).listTemplates();
      assert.equal(list.length, 5);
      for (const name of ['appointment_reminder', 'visit_confirmed']) assert.equal(list.find((x) => x.name === name)?.status, 'APPROVED', name);
    }
  });

  test('the demo templates read back as the text of the brief', async (t) => {
    const { sent } = await startMock(t, { demoProfiles: true, templateApprovalMs: 60_000 });
    const service = createTemplates({ sent, config: { sandbox: false }, now: () => START });
    const views = await service.list(DEMO_TENANTS[0]?.profileId as string);
    assert.deepEqual(views.map((v) => v.name).sort(), ['appointment_reminder', 'visit_confirmed']);
    assert.equal(views.find((v) => v.name === 'appointment_reminder')?.body, 'Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.');
    assert.equal(views.find((v) => v.name === 'visit_confirmed')?.body, 'Hi {{customer_name}}, your visit with {{business_name}} on {{visit_time}} is confirmed. We look forward to seeing you.');
    assert.ok(views.every((v) => v.status === 'APPROVED'));
    assert.deepEqual(DEMO_TEMPLATES.map((x) => x.name), ['appointment_reminder', 'visit_confirmed']);
  });
});

describe('mock Sent: creating templates', () => {
  test('a new template is PENDING and becomes APPROVED after the approval time', async (t) => {
    let ms = START;
    const { api } = await profile(t, { templateApprovalMs: 4000, now: () => ms });
    const created = await create(api, 'appointment_reminder', reminderDefinition());
    assert.equal(created.status, 'PENDING');
    ms += 3999;
    assert.equal((await api.retrieveTemplate(created.id)).status, 'PENDING');
    ms += 1;
    assert.equal((await api.retrieveTemplate(created.id)).status, 'APPROVED');
    assert.equal((await api.listTemplates()).find((x) => x.id === created.id)?.status, 'APPROVED');
  });

  test('zero approves at once', async (t) => {
    const { api } = await profile(t, { templateApprovalMs: 0 });
    assert.equal((await create(api, 'appointment_reminder', reminderDefinition())).status, 'APPROVED');
  });

  test('the default approval time is 4000 ms', () => {
    assert.equal(DEFAULT_TEMPLATE_APPROVAL_MS, 4000);
  });

  test('answers 201 with the template, its definition and its variable names', async (t) => {
    const { client, profileId } = await profile(t);
    const response = await client.templates.create({ name: 'appointment_reminder', category: 'UTILITY', language: 'en_US', submit_for_review: true, definition: reminderDefinition(), 'x-profile-id': profileId, 'Idempotency-Key': 'k1' }).asResponse();
    const body = (await response.json()) as Body;
    assert.equal(response.status, 201);
    assert.equal(body.success, true);
    assert.equal(body.data.name, 'appointment_reminder');
    assert.equal(body.data.category, 'UTILITY');
    assert.equal(body.data.language, 'en_US');
    assert.equal(body.data.customer_id, profileId);
    assert.deepEqual(body.data.variables, ['customer_name', 'business_name', 'visit_time']);
    assert.deepEqual(body.data.definition.body.multiChannel.variables[0].props, { variableType: 'text', sample: 'Emily' });
  });

  test('retrieve returns the same template', async (t) => {
    const { api } = await profile(t);
    const created = await create(api, 'appointment_reminder', reminderDefinition());
    const read = await api.retrieveTemplate(created.id);
    assert.deepEqual(read, created);
  });

  test('retrieve of an unknown id or of another profile template is a 404', async (t) => {
    const { sent, api } = await profile(t);
    const created = await create(api, 'appointment_reminder', reminderDefinition());
    const other = (await sent.organization.createProfile(profileInput({ name: 'Lakeside Fitness', shortName: 'Lakeside', idempotencyKey: 'other' }))).profileId;
    await assert.rejects(api.retrieveTemplate(UNKNOWN), SentDm.NotFoundError);
    await assert.rejects(sent.forProfile(other).retrieveTemplate(created.id), SentDm.NotFoundError);
  });

  test('a body with only sms is refused, as at Sent', async (t) => {
    const { client, profileId } = await profile(t);
    const definition = { definitionVersion: '1.0', body: { sms: { type: 'text', template: 'Hello there friend and welcome' } } } as TemplateDefinition;
    const error = await refused(client.templates.create({ name: 'sms_only', submit_for_review: true, definition, 'x-profile-id': profileId }));
    assert.equal(error.error.code, 'VALIDATION_001');
    assert.match(JSON.stringify(error.error.details), /multiChannel OR both sms and whatsapp channels/);
  });

  test('multiChannel together with sms is refused too', async (t) => {
    const { client, profileId } = await profile(t);
    const definition = { definitionVersion: '1.0', body: { multiChannel: { type: 'text', template: 'Hello there friend', variables: [] }, sms: { type: 'text', template: 'Hello' } } } as TemplateDefinition;
    const error = await refused(client.templates.create({ name: 'both_forms', submit_for_review: true, definition, 'x-profile-id': profileId }));
    assert.match(JSON.stringify(error.error.details), /multiChannel OR both/);
  });

  test('a missing definition is refused', async (t) => {
    const { client, profileId } = await profile(t);
    const error = await refused(client.templates.create({ name: 'nothing_here', 'x-profile-id': profileId }));
    assert.equal(error.error.code, 'VALIDATION_001');
  });

  const rules: [string, string, { id: number; name: string }[], RegExp][] = [
    ['two variables next to each other', 'Hello {{0:variable}} {{1:variable}} and welcome to the shop today friend', [{ id: 0, name: 'a' }, { id: 1, name: 'b' }], /adjacent/],
    ['no letter before the first variable', '{{0:variable}} this is a reminder about your visit tomorrow', [{ id: 0, name: 'a' }], /before the first variable/],
    ['no letter after the last variable', 'Hello this is a reminder about your visit on {{0:variable}}.', [{ id: 0, name: 'a' }], /after the last variable/],
    ['too few words', 'Hello {{0:variable}} and {{1:variable}} are here', [{ id: 0, name: 'a' }, { id: 1, name: 'b' }], /at least 5 words/],
    ['a leading line break', '\nHello {{0:variable}} and welcome to the shop today friend', [{ id: 0, name: 'a' }], /start or end with a line break/],
    ['a trailing line break', 'Hello {{0:variable}} and welcome to the shop today friend\n', [{ id: 0, name: 'a' }], /start or end with a line break/],
    ['three line breaks in a row', 'Hello {{0:variable}}\n\n\nand welcome to the shop today friend', [{ id: 0, name: 'a' }], /two consecutive line breaks/],
    ['five spaces in a row', 'Hello {{0:variable}}     and welcome to the shop today friend', [{ id: 0, name: 'a' }], /four consecutive spaces/],
    ['more than 1024 characters', `Hello {{0:variable}} ${'word '.repeat(210)}end`, [{ id: 0, name: 'a' }], /at most 1024/],
    ['a placeholder without a variable', 'Hello {{0:variable}} and welcome to the shop today friend', [], /needs a matching entry/],
    ['a variable without a placeholder', 'Hello there and welcome to the shop today friend', [{ id: 0, name: 'a' }], /needs a matching entry/],
    ['duplicate variable ids', 'Hello {{0:variable}} and {{0:variable}} welcome to the shop today friend', [{ id: 0, name: 'a' }, { id: 0, name: 'b' }], /unique IDs/],
  ];
  for (const [title, template, variables, pattern] of rules) {
    test(`refuses ${title}`, async (t) => {
      const { client, profileId } = await profile(t);
      const error = await refused(client.templates.create({ name: 'broken_one', submit_for_review: true, definition: multiChannel(template, variables), 'x-profile-id': profileId }));
      assert.equal(error.error.code, 'VALIDATION_001');
      assert.match(JSON.stringify(error.error.details), pattern);
    });
  }

  test('a variable without a sample is refused', async (t) => {
    const { client, profileId } = await profile(t);
    const definition = multiChannel('Hello {{0:variable}} and welcome to the shop today friend', [{ id: 0, name: 'a' }]);
    const variable = definition.body.multiChannel?.variables?.[0];
    if (variable) variable.props = { variableType: 'text' } as never;
    const error = await refused(client.templates.create({ name: 'no_sample', submit_for_review: true, definition, 'x-profile-id': profileId }));
    assert.match(JSON.stringify(error.error.details), /sample/);
  });

  test('a name is required and the sent_ prefix is reserved', async (t) => {
    const { client, profileId } = await profile(t);
    const first = await refused(client.templates.create({ name: '', submit_for_review: true, definition: reminderDefinition(), 'x-profile-id': profileId }));
    assert.ok(first.error.details.name);
    const second = await refused(client.templates.create({ name: 'sent_welcome', submit_for_review: true, definition: reminderDefinition(), 'x-profile-id': profileId }));
    assert.match(second.error.details.name[0], /reserved/);
  });

  test('a name that is already used is a 409', async (t) => {
    const { api } = await profile(t);
    await create(api, 'appointment_reminder', reminderDefinition(), 'k1');
    await assert.rejects(create(api, 'APPOINTMENT_REMINDER', reminderDefinition(), 'k2'), SentDm.ConflictError);
  });

  test('the same name can exist in two profiles', async (t) => {
    const { sent, api } = await profile(t);
    const other = (await sent.organization.createProfile(profileInput({ name: 'Lakeside Fitness', shortName: 'Lakeside', idempotencyKey: 'other' }))).profileId;
    const first = await create(api, 'appointment_reminder', reminderDefinition(), 'k1');
    const second = await create(sent.forProfile(other), 'appointment_reminder', reminderDefinition(), 'k1');
    assert.notEqual(first.id, second.id);
  });

  test('replaying an idempotency key returns the same template and creates one', async (t) => {
    const { api } = await profile(t);
    const first = await create(api, 'appointment_reminder', reminderDefinition(), 'same');
    const second = await create(api, 'appointment_reminder', reminderDefinition(), 'same');
    assert.equal(second.id, first.id);
    assert.equal((await api.listTemplates()).filter((x) => x.name === 'appointment_reminder').length, 1);
  });

  test('a template that is not submitted for review stays a DRAFT', async (t) => {
    const { client, profileId } = await profile(t);
    const response = await client.templates.create({ name: 'draft_one', definition: reminderDefinition(), 'x-profile-id': profileId }).asResponse();
    assert.equal(((await response.json()) as Body).data.status, 'DRAFT');
  });

  test('the control route fixes a status, and bad input is refused', async (t) => {
    const { api, url, profileId } = await profile(t, { templateApprovalMs: 60_000 });
    const created = await create(api, 'appointment_reminder', reminderDefinition());
    assert.equal((await setStatus(url, profileId, created.id, 'rejected')).status, 200);
    assert.equal((await api.retrieveTemplate(created.id)).status, 'REJECTED');
    assert.equal((await setStatus(url, profileId, created.id, 'DONE')).status, 400);
    assert.equal((await setStatus(url, profileId, UNKNOWN, 'APPROVED')).status, 404);
    assert.equal((await setStatus(url, UNKNOWN, created.id, 'APPROVED')).status, 404);
  });
});

describe('mock Sent: sending', () => {
  async function approved(t: TestContext, options: MockSentOptions = {}, withSender = true) {
    const env = await profile(t, options, withSender);
    const template = await create(env.api, 'appointment_reminder', reminderDefinition());
    return { ...env, template };
  }

  test('a template send answers 202 with the rendered text for every recipient', async (t) => {
    const { client, profileId } = await approved(t);
    const { data } = await client.messages.send({ to: [US_PHONE, '+15550100124'], template: { name: 'appointment_reminder', parameters: VALUES }, 'x-profile-id': profileId });
    assert.equal(data?.status, 'QUEUED');
    assert.deepEqual(data?.recipients?.map((r) => r.body), [RENDERED, RENDERED]);
    assert.equal(data?.template_name, 'appointment_reminder');
  });

  test('the SDK send by id works', async (t) => {
    const { client, profileId, template } = await approved(t);
    const { data } = await client.messages.send({ to: [US_PHONE], template: { id: template.id, parameters: VALUES }, 'x-profile-id': profileId });
    assert.equal(data?.recipients?.[0]?.body, RENDERED);
    assert.equal(data?.template_id, template.id);
  });

  test('a free text send has no rendered body in the answer', async (t) => {
    const { client, profileId } = await approved(t);
    const { data } = await client.messages.send({ to: [US_PHONE], text: 'See you at 3pm.', 'x-profile-id': profileId });
    assert.equal(data?.recipients?.[0]?.body, null);
  });

  test('an unknown template is a 404', async (t) => {
    const { client, profileId } = await approved(t);
    await assert.rejects(client.messages.send({ to: [US_PHONE], template: { name: 'nope_template', parameters: VALUES }, 'x-profile-id': profileId }), SentDm.NotFoundError);
  });

  test('a template of another profile cannot be used', async (t) => {
    const { sent, client } = await approved(t);
    const other = (await sent.organization.createProfile(profileInput({ name: 'Lakeside Fitness', shortName: 'Lakeside', idempotencyKey: 'other' }))).profileId;
    await assert.rejects(client.messages.send({ to: [US_PHONE], template: { name: 'appointment_reminder', parameters: VALUES }, 'x-profile-id': other }), SentDm.NotFoundError);
  });

  test('a missing value is a 400 that names the variable', async (t) => {
    const { client, profileId } = await approved(t);
    const error = await refused(client.messages.send({ to: [US_PHONE], template: { name: 'appointment_reminder', parameters: { customer_name: 'Emily' } }, 'x-profile-id': profileId }));
    assert.deepEqual(error.error.details.parameters, ['business_name is required.', 'visit_time is required.']);
  });

  test('text together with a template is a 400', async (t) => {
    const { client, profileId } = await approved(t);
    const error = await refused(client.messages.send({ to: [US_PHONE], text: 'Hello', template: { name: 'appointment_reminder', parameters: VALUES }, 'x-profile-id': profileId }));
    assert.ok(error.error.details.template);
  });

  test('replaying a template send returns the same message and posts the webhooks once', async (t) => {
    const hook = await receiver(t);
    const { api, mock } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    const first = await api.send({ to: US_PHONE, template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'same' });
    const second = await api.send({ to: US_PHONE, template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'same' });
    await mock.idle();
    assert.equal(second.messageId, first.messageId);
    assert.equal(second.body, RENDERED);
    assert.equal(hook.received.length, 2);
  });

  test('an approved template to a number with a sender is sent and delivered, no conversation needed', async (t) => {
    const hook = await receiver(t);
    const { api, mock, profileId } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    const { messageId } = await api.send({ to: US_PHONE, template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'k1' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => r.json.event), ['message.sent', 'message.delivered']);
    assert.equal(hook.received[0]?.json.payload.message_id, messageId);
    assert.equal(hook.received[0]?.json.payload.account_id, profileId);
  });

  test('a template that is not approved when the message is released is blocked with BUSINESS_005', async (t) => {
    const hook = await receiver(t);
    const { api, mock, profileId } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET, templateApprovalMs: 600_000 });
    const { messageId, body } = await api.send({ to: US_PHONE, template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'k1' });
    await mock.idle();
    assert.equal(body, RENDERED);
    assert.equal(hook.received.length, 1);
    assert.deepEqual(hook.received[0]?.json, {
      field: 'message',
      event: 'message.blocked',
      payload: { message_id: messageId, message_status: 'BLOCKED', channel: 'sms', account_id: profileId, reason_code: 'BUSINESS_005', reason: reasonFor('BUSINESS_005') },
    });
    assert.match(hook.received[0]?.json.payload.reason, /it is not approved/);
  });

  test('a rejected template is blocked too, and the message has no price', async (t) => {
    const hook = await receiver(t);
    const { api, mock, template, url, profileId } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    await setStatus(url, profileId, template.id, 'REJECTED');
    const { messageId } = await api.send({ to: US_PHONE, template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'k1' });
    await mock.idle();
    assert.equal(hook.received[0]?.json.payload.reason_code, 'BUSINESS_005');
    assert.deepEqual(await api.retrieveMessage(messageId), { price: null });
    assert.equal(mock.messages.get(messageId)?.status, 'BLOCKED');
  });

  test('free text to a number that never replied is blocked with CONVERSATION_TEMPLATE_REQUIRED', async (t) => {
    const hook = await receiver(t);
    const { api, mock, profileId } = await profile(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    const { messageId } = await api.send({ to: US_PHONE, text: 'See you at 3pm.', idempotencyKey: 'k1' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => r.json.event), ['message.blocked']);
    assert.deepEqual(hook.received[0]?.json.payload, {
      message_id: messageId,
      message_status: 'BLOCKED',
      channel: 'sms',
      account_id: profileId,
      reason_code: 'CONVERSATION_TEMPLATE_REQUIRED',
      reason: 'Only a template message can be sent outside an open conversation window',
    });
  });

  test('once the contact has replied, free text is delivered', async (t) => {
    const hook = await receiver(t);
    const { api, mock, url, profileId } = await profile(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    assert.equal((await markReplied(url, profileId, US_PHONE)).status, 200);
    await api.send({ to: US_PHONE, text: 'See you at 3pm.', idempotencyKey: 'k1' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => r.json.event), ['message.sent', 'message.delivered']);
  });

  test('a reply opens the conversation for that number and that profile only', async (t) => {
    const hook = await receiver(t);
    const { sent, api, mock, url, profileId } = await profile(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    const other = (await sent.organization.createProfile(profileInput({ name: 'Lakeside Fitness', shortName: 'Lakeside', idempotencyKey: 'other' }))).profileId;
    await addSender(url, other);
    await markReplied(url, profileId, US_PHONE);
    await api.send({ to: '+15550100124', text: 'Different number', idempotencyKey: 'k1' });
    await sent.forProfile(other).send({ to: US_PHONE, text: 'Different profile', idempotencyKey: 'k2' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => r.json.event), ['message.blocked', 'message.blocked']);
  });

  test('the replied control route rejects a bad phone and an unknown profile', async (t) => {
    const { url, profileId } = await profile(t);
    assert.equal((await markReplied(url, profileId, '5550100123')).status, 400);
    assert.equal((await control(url, `/__mock/profiles/${profileId}/replied`, {})).status, 400);
    assert.equal((await markReplied(url, UNKNOWN, US_PHONE)).status, 404);
  });

  test('without a sender, a free text send that never got a reply is blocked, not failed', async (t) => {
    const hook = await receiver(t);
    const { api, mock } = await profile(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET }, false);
    await api.send({ to: US_PHONE, text: 'Hello', idempotencyKey: 'k1' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => r.json.event), ['message.blocked']);
  });

  test('without a sender, a conversation or an approved template still ends FAILED with DELIVERY_003', async (t) => {
    const hook = await receiver(t);
    const { api, mock, url, profileId } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET }, false);
    await markReplied(url, profileId, US_PHONE);
    await api.send({ to: US_PHONE, text: 'Hello', idempotencyKey: 'k1' });
    await api.send({ to: '+15550100124', template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'k2' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => [r.json.event, r.json.payload.reason_code]), [['message.failed', 'DELIVERY_003'], ['message.failed', 'DELIVERY_003']]);
  });

  test('a template send outside +1 is delivered without a US sender', async (t) => {
    const hook = await receiver(t);
    const { api, mock } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET }, false);
    await api.send({ to: '+447700900123', template: { name: 'appointment_reminder', parameters: VALUES }, idempotencyKey: 'k1' });
    await mock.idle();
    assert.deepEqual(hook.received.map((r) => r.json.event), ['message.sent', 'message.delivered']);
  });

  test('a sandbox template send is accepted and nothing is delivered', async (t) => {
    const hook = await receiver(t);
    const { client, mock, profileId } = await approved(t, { webhookUrl: hook.url, webhookSecret: WEBHOOK_SECRET });
    const { data } = await client.messages.send({ to: [US_PHONE], template: { name: 'appointment_reminder', parameters: VALUES }, sandbox: true, 'x-profile-id': profileId });
    await mock.idle();
    assert.equal(data?.recipients?.[0]?.body, RENDERED);
    assert.equal(hook.received.length, 0);
  });

  test('the request log has no message text or values', async (t) => {
    const logs: string[] = [];
    const { api, mock } = await approved(t, { log: (line) => logs.push(line) });
    await api.send({ to: US_PHONE, template: { name: 'appointment_reminder', parameters: { ...VALUES, customer_name: 'Private Name' } }, idempotencyKey: 'secret-key' });
    await mock.idle();
    const text = logs.join('\n');
    assert.match(text, /^POST \/v3\/templates 201$/m);
    assert.ok(!text.includes('Private Name'));
    assert.ok(!text.includes('Hi Private'));
  });
});

describe('mock Sent: the command line', () => {
  test('the header says that real Sent rejects the fictional 555 numbers', () => {
    const header = readFileSync(new URL('../scripts/mock-sent.ts', import.meta.url), 'utf8').split('\n').slice(0, 60).join('\n');
    assert.match(header, /1555010xxxx/);
    assert.match(header, /VALIDATION_002/);
    assert.match(header, /accepts them/);
  });

  test('--help lists the template routes, the control routes and the approval setting', () => {
    assert.match(USAGE, /GET {4}\/v3\/templates/);
    assert.match(USAGE, /POST {3}\/v3\/templates/);
    assert.match(USAGE, /GET {4}\/v3\/templates\/:id/);
    assert.match(USAGE, /MOCK_TEMPLATE_APPROVAL_MS/);
    assert.match(USAGE, /default 4000/);
    assert.match(USAGE, /POST \/__mock\/profiles\/:id\/replied/);
    assert.match(USAGE, /POST \/__mock\/profiles\/:id\/templates\/:templateId/);
    assert.match(USAGE, /CONVERSATION_TEMPLATE_REQUIRED/);
    assert.match(USAGE, /BUSINESS_005/);
    assert.match(USAGE, /appointment_reminder and visit_confirmed/);
  });

  test('a bad approval time is refused', async () => {
    for (const value of ['abc', '-1', '4000000', '1.5']) {
      const lines: string[] = [];
      const result = await start([], { MOCK_SENT_PORT: '0', MOCK_TEMPLATE_APPROVAL_MS: value }, (line) => lines.push(line));
      assert.equal(result.code, 1, value);
      assert.match(lines.join('\n'), /MOCK_TEMPLATE_APPROVAL_MS must be a whole number/);
    }
  });

  test('the start message says how long a new template stays pending', async (t) => {
    const fast: string[] = [];
    const first = await start([], { MOCK_SENT_PORT: '0', MOCK_TEMPLATE_APPROVAL_MS: '0' }, (line) => fast.push(line));
    assert.ok(first.mock);
    t.after(() => first.mock?.close());
    assert.match(fast.join('\n'), /New templates are approved immediately/);

    const slow: string[] = [];
    const second = await start([], { MOCK_SENT_PORT: '0' }, (line) => slow.push(line));
    assert.ok(second.mock);
    t.after(() => second.mock?.close());
    assert.match(slow.join('\n'), /New templates stay PENDING for 4000 ms, then become APPROVED/);
  });

  test('the started mock uses the configured approval time', async (t) => {
    const { mock } = await start([], { MOCK_SENT_PORT: '0', MOCK_TEMPLATE_APPROVAL_MS: '0' }, () => undefined);
    assert.ok(mock);
    t.after(() => mock.close());
    const { url } = { url: `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}` };
    const client = new SentDm({ apiKey: ORG_KEY, baseURL: url, maxRetries: 0 });
    const sent = createSent({ sandbox: false }, client);
    const { profileId } = await sent.organization.createProfile(profileInput());
    assert.equal((await create(sent.forProfile(profileId), 'appointment_reminder', reminderDefinition())).status, 'APPROVED');
  });
});
