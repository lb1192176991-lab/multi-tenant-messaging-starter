import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import SentDm from '@sentdm/sentdm';
import type { Template } from '@sentdm/sentdm/resources/templates';
import { explainSentError, NO_INHERIT_FIX } from '../src/errors';
import { createSent, MAX_LISTED_TEMPLATES, SANDBOX_PROFILE_PREFIX, toSentTemplate } from '../src/sent';
import { buildDefinition } from '../src/templates';
import { ORG_KEY } from './helpers';

interface Seen {
  method: string;
  path: string;
  search: string;
  headers: Headers;
  body: Record<string, unknown> | null;
}

type Reply = { status: number; body?: unknown };

// The real SDK with a stub transport, so the headers and bodies checked here are the ones that go on the wire.
function wire(...replies: Reply[]) {
  const seen: Seen[] = [];
  const queue = [...replies];
  const stub = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    seen.push({ method: init?.method ?? 'GET', path: url.pathname, search: url.search, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) : null });
    const reply = queue.shift() ?? { status: 200, body: {} };
    if (reply.status === 204) return new Response(null, { status: 204 });
    return new Response(JSON.stringify(reply.body ?? {}), { status: reply.status, headers: { 'content-type': 'application/json' } });
  };
  const client = new SentDm({ apiKey: ORG_KEY, baseURL: 'https://sent.test', fetch: stub, maxRetries: 0 });
  return { seen, client };
}

const profile = { success: true, data: { id: 'prof-9', api_key: 'profile-key-that-must-be-dropped' } };
const input = { name: 'Maple Street Dental', shortName: 'Maple', inheritCompliance: true, usNumber: false, billing: 'organization' as const, idempotencyKey: 'tenant-t1-create-1' };

describe('organization calls', () => {
  test('createProfile posts the name, sender name, compliance, billing and sandbox flag with the idempotency key', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    const created = await createSent({ sandbox: false }, client).organization.createProfile(input);
    assert.deepEqual(created, { profileId: 'prof-9', complete: true });
    const [call] = seen;
    assert.equal(call?.method, 'POST');
    assert.match(call?.path ?? '', /sender-profiles$/);
    assert.deepEqual(call?.body, {
      name: 'Maple Street Dental',
      short_name: 'Maple',
      compliance: { brand: { inherit: true }, campaign: { inherit: true } },
      billing: { inherit: true },
      sandbox: false,
    });
    assert.equal(call?.headers.get('idempotency-key'), 'tenant-t1-create-1');
    assert.equal(call?.headers.get('x-profile-id'), null);
  });

  test('createProfile never returns the profile api key', async () => {
    const { client } = wire({ status: 201, body: profile });
    const created = await createSent({ sandbox: false }, client).organization.createProfile(input);
    assert.ok(!JSON.stringify(created).includes('profile-key'));
    assert.deepEqual(Object.keys(created).sort(), ['complete', 'profileId']);
  });

  test('without inherited compliance the compliance block is omitted, and profile billing leaves the billing block out', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile({ ...input, inheritCompliance: false, billing: 'profile' });
    assert.equal(seen[0]?.body?.compliance, undefined);
    assert.equal('billing' in (seen[0]?.body ?? {}), false);
  });

  test('a 202 means something is still provisioning', async () => {
    const { client } = wire({ status: 202, body: profile });
    const created = await createSent({ sandbox: false }, client).organization.createProfile(input);
    assert.equal(created.complete, false);
    assert.equal(created.profileId, 'prof-9');
  });

  test('sandbox mode sends sandbox true', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: true }, client).organization.createProfile(input);
    assert.equal(seen[0]?.body?.sandbox, true);
  });

  test('a sandbox create without an id gets a local sandbox-<uuid> profile id', async () => {
    const { client } = wire({ status: 201, body: { success: true, data: {} } });
    const created = await createSent({ sandbox: true }, client).organization.createProfile(input);
    assert.match(created.profileId, new RegExp(`^${SANDBOX_PROFILE_PREFIX}[0-9a-f-]{36}$`));
  });

  test('a live create without an id is an error', async () => {
    const { client } = wire({ status: 201, body: { success: true, data: {} } });
    await assert.rejects(createSent({ sandbox: false }, client).organization.createProfile(input), /without a profile id/);
  });

  test('createProfile errors reach the caller as SDK errors', async () => {
    const { client } = wire({ status: 403, body: { error: { code: 'AUTH_005', message: 'not onboarded' } } });
    await assert.rejects(createSent({ sandbox: false }, client).organization.createProfile(input), (err) => err instanceof SentDm.PermissionDeniedError);
  });

  test('deleteProfile calls DELETE on the profile and treats 204 as done', async () => {
    const { seen, client } = wire({ status: 204 });
    await createSent({ sandbox: false }, client).organization.deleteProfile('prof-9');
    assert.equal(seen[0]?.method, 'DELETE');
    assert.match(seen[0]?.path ?? '', /sender-profiles\/prof-9$/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), null);
  });

  test('deleteProfile treats 404 as already deleted', async () => {
    const { client } = wire({ status: 404, body: { error: { code: 'RESOURCE_001', message: 'gone' } } });
    await createSent({ sandbox: false }, client).organization.deleteProfile('prof-9');
  });

  test('deleteProfile surfaces other failures', async () => {
    const { client } = wire({ status: 409, body: { error: { code: 'BUSINESS_100', message: 'open balance' } } });
    await assert.rejects(createSent({ sandbox: false }, client).organization.deleteProfile('prof-9'), (err) => err instanceof SentDm.ConflictError);
  });

  test('a local sandbox profile is deleted without a request', async () => {
    const { seen, client } = wire();
    await createSent({ sandbox: true }, client).organization.deleteProfile(`${SANDBOX_PROFILE_PREFIX}abc`);
    assert.equal(seen.length, 0);
  });

  test('getProfile returns the id and name, or null for 404', async () => {
    const found = wire({ status: 200, body: { data: { id: 'prof-9', name: 'Maple Street Dental' } } });
    assert.deepEqual(await createSent({ sandbox: false }, found.client).organization.getProfile('prof-9'), { id: 'prof-9', name: 'Maple Street Dental' });
    const gone = wire({ status: 404, body: {} });
    assert.equal(await createSent({ sandbox: false }, gone.client).organization.getProfile('prof-9'), null);
  });
});

describe('profile scoped calls', () => {
  test('send posts to one number with the text, sandbox flag, idempotency key and x-profile-id', async () => {
    const { seen, client } = wire({ status: 202, body: { data: { recipients: [{ message_id: 'sm-77' }] } } });
    const result = await createSent({ sandbox: true }, client).forProfile('prof-9').send({ to: '+15550100111', text: 'See you at 3pm.', idempotencyKey: 'tenant-t1-msg-m1' });
    assert.deepEqual(result, { messageId: 'sm-77', body: null });
    const [call] = seen;
    assert.equal(call?.method, 'POST');
    assert.match(call?.path ?? '', /messages$/);
    assert.deepEqual(call?.body, { to: ['+15550100111'], text: 'See you at 3pm.', sandbox: true });
    assert.equal(call?.headers.get('x-profile-id'), 'prof-9');
    assert.equal(call?.headers.get('idempotency-key'), 'tenant-t1-msg-m1');
  });

  test('send without a message id in the answer is an error', async () => {
    const { client } = wire({ status: 202, body: { data: { recipients: [] } } });
    await assert.rejects(createSent({ sandbox: false }, client).forProfile('prof-9').send({ to: '+15550100111', text: 'Hi', idempotencyKey: 'k' }), /without a message id/);
  });

  test('retrieveMessage reads the price with x-profile-id', async () => {
    const { seen, client } = wire({ status: 200, body: { data: { id: 'sm-77', price: 0.0125 } } });
    const result = await createSent({ sandbox: false }, client).forProfile('prof-9').retrieveMessage('sm-77');
    assert.deepEqual(result, { price: 0.0125 });
    assert.equal(seen[0]?.method, 'GET');
    assert.match(seen[0]?.path ?? '', /messages\/sm-77/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), 'prof-9');
  });

  test('retrieveMessage turns a missing price into null', async () => {
    const { client } = wire({ status: 200, body: { data: { id: 'sm-77' } } });
    assert.deepEqual(await createSent({ sandbox: false }, client).forProfile('prof-9').retrieveMessage('sm-77'), { price: null });
  });

  test('channels reads the markets with x-profile-id', async () => {
    const { seen, client } = wire({ status: 200, body: { data: { sms: [{ country: 'US', number_type: 'TEN_DLC', status: 'ACTIVE' }] } } });
    const state = await createSent({ sandbox: false }, client).forProfile('prof-9').channels();
    assert.equal(state.sms?.[0]?.country, 'US');
    assert.match(seen[0]?.path ?? '', /channels$/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), 'prof-9');
  });

  test('channels with no data is an empty state', async () => {
    const { client } = wire({ status: 200, body: {} });
    assert.deepEqual(await createSent({ sandbox: false }, client).forProfile('prof-9').channels(), {});
  });

  test('every call of a profile api names that profile', async () => {
    const { seen, client } = wire(
      { status: 202, body: { data: { recipients: [{ message_id: 'sm-1' }] } } },
      { status: 200, body: { data: {} } },
      { status: 200, body: { data: {} } },
    );
    const api = createSent({ sandbox: false }, client).forProfile('prof-42');
    await api.send({ to: '+15550100111', text: 'Hi', idempotencyKey: 'k' });
    await api.retrieveMessage('sm-1');
    await api.channels();
    assert.equal(seen.length, 3);
    for (const call of seen) assert.equal(call.headers.get('x-profile-id'), 'prof-42');
  });

  test('the organization api never sets x-profile-id', async () => {
    const { seen, client } = wire({ status: 201, body: profile }, { status: 204 }, { status: 200, body: { data: { id: 'prof-9' } } });
    const sent = createSent({ sandbox: false }, client);
    await sent.organization.createProfile(input);
    await sent.organization.deleteProfile('prof-9');
    await sent.organization.getProfile('prof-9');
    assert.equal(seen.length, 3);
    for (const call of seen) assert.equal(call.headers.get('x-profile-id'), null);
  });
});

const REMINDER = 'Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.';
const definition = buildDefinition({ name: 'appointment_reminder', body: REMINDER, variables: ['customer_name', 'business_name', 'visit_time'] });
const stored = (over: Partial<Template> = {}): Template => ({
  customer_id: 'prof-9',
  id: 'tpl-1',
  name: 'appointment_reminder',
  status: 'APPROVED',
  created_at: '2026-03-10T12:00:00.000Z',
  definition,
  ...over,
});

describe('sending with a template', () => {
  const answer = (body: string | null) => ({ status: 202, body: { data: { recipients: [{ message_id: 'sm-5', to: '+15550100111', body }], status: 'QUEUED' } } });
  const parameters = { customer_name: 'Emily', business_name: 'Maple Street Dental', visit_time: 'Friday at 3 pm' };

  test('posts the template name and the values, and no text', async () => {
    const { seen, client } = wire(answer('Hi Emily'));
    await createSent({ sandbox: false }, client).forProfile('prof-9').send({ to: '+15550100111', template: { name: 'appointment_reminder', parameters }, idempotencyKey: 'tenant-t1-msg-m1' });
    const [call] = seen;
    assert.equal(call?.method, 'POST');
    assert.match(call?.path ?? '', /messages$/);
    assert.deepEqual(call?.body, { to: ['+15550100111'], template: { name: 'appointment_reminder', parameters }, sandbox: false });
    assert.equal(Object.hasOwn(seen[0]?.body ?? {}, 'text'), false);
  });

  test('carries x-profile-id and the Idempotency-Key', async () => {
    const { seen, client } = wire(answer('Hi Emily'));
    await createSent({ sandbox: false }, client).forProfile('prof-9').send({ to: '+15550100111', template: { name: 'appointment_reminder', parameters }, idempotencyKey: 'tenant-t1-msg-m1' });
    assert.equal(seen[0]?.headers.get('x-profile-id'), 'prof-9');
    assert.equal(seen[0]?.headers.get('idempotency-key'), 'tenant-t1-msg-m1');
  });

  test('returns the rendered body that Sent reports for the recipient', async () => {
    const { client } = wire(answer(RENDERED_EXAMPLE));
    const result = await createSent({ sandbox: false }, client).forProfile('prof-9').send({ to: '+15550100111', template: { name: 'appointment_reminder', parameters }, idempotencyKey: 'k' });
    assert.deepEqual(result, { messageId: 'sm-5', body: RENDERED_EXAMPLE });
  });

  test('returns a null body when Sent leaves it out', async () => {
    const { client } = wire({ status: 202, body: { data: { recipients: [{ message_id: 'sm-5' }] } } });
    const result = await createSent({ sandbox: false }, client).forProfile('prof-9').send({ to: '+15550100111', template: { name: 'appointment_reminder', parameters }, idempotencyKey: 'k' });
    assert.deepEqual(result, { messageId: 'sm-5', body: null });
  });

  test('keeps the sandbox flag on a template send', async () => {
    const { seen, client } = wire(answer(null));
    await createSent({ sandbox: true }, client).forProfile('prof-9').send({ to: '+15550100111', template: { name: 'appointment_reminder', parameters }, idempotencyKey: 'k' });
    assert.equal(seen[0]?.body?.sandbox, true);
  });

  test('a free text send posts text and no template', async () => {
    const { seen, client } = wire(answer(null));
    await createSent({ sandbox: false }, client).forProfile('prof-9').send({ to: '+15550100111', text: 'See you at 3pm.', idempotencyKey: 'k' });
    assert.equal(seen[0]?.body?.template, undefined);
    assert.equal(seen[0]?.body?.text, 'See you at 3pm.');
  });
});

const RENDERED_EXAMPLE = 'Hi Emily, this is a reminder from Maple Street Dental about your visit on Friday at 3 pm. Please call us if you need to change it.';

describe('creating a template', () => {
  const created = { status: 201, body: { success: true, data: stored({ status: 'PENDING' }) } };

  test('posts a UTILITY en_US template for review with a multiChannel body', async () => {
    const { seen, client } = wire(created);
    await createSent({ sandbox: false }, client).forProfile('prof-9').createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'tenant-template-prof-9-abc' });
    const [call] = seen;
    assert.equal(call?.method, 'POST');
    assert.match(call?.path ?? '', /templates$/);
    assert.deepEqual(call?.body, { name: 'appointment_reminder', category: 'UTILITY', language: 'en_US', submit_for_review: true, definition });
  });

  test('the body of the definition has multiChannel and nothing else', async () => {
    const { seen, client } = wire(created);
    await createSent({ sandbox: false }, client).forProfile('prof-9').createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'k' });
    const sentDefinition = seen[0]?.body?.definition as { body: Record<string, unknown> } | undefined;
    const body = sentDefinition?.body ?? {};
    assert.deepEqual(Object.keys(body), ['multiChannel']);
    const multi = body.multiChannel as { type: string; template: string; variables: { id: number; name: string; type: string; props: Record<string, string> }[] };
    assert.equal(multi.type, 'text');
    assert.match(multi.template, /^Hi \{\{0:variable\}\}, this is a reminder from \{\{1:variable\}\}/);
    assert.deepEqual(multi.variables.map((v) => [v.id, v.name, v.type]), [[0, 'customer_name', 'variable'], [1, 'business_name', 'variable'], [2, 'visit_time', 'variable']]);
    assert.deepEqual(multi.variables[0]?.props, { variableType: 'text', sample: 'Emily' });
  });

  test('carries x-profile-id and the Idempotency-Key and no sandbox flag', async () => {
    const { seen, client } = wire(created);
    await createSent({ sandbox: true }, client).forProfile('prof-9').createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'tenant-template-prof-9-abc' });
    assert.equal(seen[0]?.headers.get('x-profile-id'), 'prof-9');
    assert.equal(seen[0]?.headers.get('idempotency-key'), 'tenant-template-prof-9-abc');
    assert.equal(seen[0]?.body?.sandbox, undefined);
  });

  test('returns the id, the status and the body Sent stored', async () => {
    const { client } = wire(created);
    const template = await createSent({ sandbox: false }, client).forProfile('prof-9').createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'k' });
    assert.equal(template.id, 'tpl-1');
    assert.equal(template.status, 'PENDING');
    assert.equal(template.createdAt, '2026-03-10T12:00:00.000Z');
    assert.match(template.body ?? '', /^Hi \{\{0:variable\}\}/);
    assert.deepEqual(template.variables.map((v) => v.name), ['customer_name', 'business_name', 'visit_time']);
  });

  test('an answer without an id is an error', async () => {
    const { client } = wire({ status: 201, body: { success: true, data: {} } });
    await assert.rejects(createSent({ sandbox: false }, client).forProfile('prof-9').createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'k' }), /without an id/);
  });

  test('a 400 reaches the caller as an SDK error with its details', async () => {
    const { client } = wire({ status: 400, body: { error: { code: 'VALIDATION_001', message: 'Body must have either multiChannel OR both sms and whatsapp channels' } } });
    await assert.rejects(createSent({ sandbox: false }, client).forProfile('prof-9').createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'k' }), (err) => err instanceof SentDm.BadRequestError);
  });
});

describe('listing and reading templates', () => {
  const page = (templates: Template[], hasMore = false, number = 1) => ({ status: 200, body: { success: true, data: { templates, pagination: { page: number, page_size: 50, has_more: hasMore } } } });

  test('lists with x-profile-id and a page size', async () => {
    const { seen, client } = wire(page([stored()]));
    const list = await createSent({ sandbox: false }, client).forProfile('prof-9').listTemplates();
    assert.equal(seen[0]?.method, 'GET');
    assert.match(seen[0]?.path ?? '', /templates$/);
    assert.match(seen[0]?.search ?? '', /page_size=50/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), 'prof-9');
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, 'appointment_reminder');
    assert.equal(list[0]?.status, 'APPROVED');
  });

  test('a list item carries the body and the variables from its definition', async () => {
    const { client } = wire(page([stored()]));
    const [template] = await createSent({ sandbox: false }, client).forProfile('prof-9').listTemplates();
    assert.match(template?.body ?? '', /\{\{2:variable\}\}/);
    assert.deepEqual(template?.variables, [
      { id: 0, name: 'customer_name' },
      { id: 1, name: 'business_name' },
      { id: 2, name: 'visit_time' },
    ]);
  });

  test('an item without a definition has a null body', async () => {
    const { client } = wire(page([stored({ definition: undefined, variables: ['customer_name'] })]));
    const [template] = await createSent({ sandbox: false }, client).forProfile('prof-9').listTemplates();
    assert.equal(template?.body, null);
    assert.deepEqual(template?.variables, [{ id: 0, name: 'customer_name' }]);
  });

  test('an empty answer is an empty list', async () => {
    const { client } = wire({ status: 200, body: { success: true, data: {} } });
    assert.deepEqual(await createSent({ sandbox: false }, client).forProfile('prof-9').listTemplates(), []);
  });

  test('follows the next page while Sent says there is more', async () => {
    const { seen, client } = wire(page([stored({ id: 'tpl-1' })], true, 1), page([stored({ id: 'tpl-2' })], false, 2));
    const list = await createSent({ sandbox: false }, client).forProfile('prof-9').listTemplates();
    assert.deepEqual(list.map((t) => t.id), ['tpl-1', 'tpl-2']);
    assert.equal(seen.length, 2);
    assert.match(seen[1]?.search ?? '', /page=2/);
    assert.equal(seen[1]?.headers.get('x-profile-id'), 'prof-9');
  });

  test('stops after the most templates it will read', async () => {
    const full = (start: number) => page(Array.from({ length: 50 }, (_, i) => stored({ id: `tpl-${start + i}` })), true, 1 + start / 50);
    const { seen, client } = wire(full(0), full(50), full(100), full(150), full(200), full(250));
    const list = await createSent({ sandbox: false }, client).forProfile('prof-9').listTemplates();
    assert.equal(list.length, MAX_LISTED_TEMPLATES);
    assert.ok(seen.length <= 5);
  });

  test('retrieve reads one template with x-profile-id', async () => {
    const { seen, client } = wire({ status: 200, body: { success: true, data: stored() } });
    const template = await createSent({ sandbox: false }, client).forProfile('prof-9').retrieveTemplate('tpl-1');
    assert.equal(seen[0]?.method, 'GET');
    assert.match(seen[0]?.path ?? '', /templates\/tpl-1$/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), 'prof-9');
    assert.equal(template.id, 'tpl-1');
  });

  test('retrieve without data is an error', async () => {
    const { client } = wire({ status: 200, body: { success: true } });
    await assert.rejects(createSent({ sandbox: false }, client).forProfile('prof-9').retrieveTemplate('tpl-1'), /without a template/);
  });

  test('retrieve of a missing template is a 404 error', async () => {
    const { client } = wire({ status: 404, body: { error: { code: 'RESOURCE_001', message: 'gone' } } });
    await assert.rejects(createSent({ sandbox: false }, client).forProfile('prof-9').retrieveTemplate('tpl-1'), (err) => err instanceof SentDm.NotFoundError);
  });

  test('every template call of a profile api names that profile', async () => {
    const { seen, client } = wire(page([stored()]), { status: 200, body: { data: stored() } }, created2());
    const api = createSent({ sandbox: false }, client).forProfile('prof-42');
    await api.listTemplates();
    await api.retrieveTemplate('tpl-1');
    await api.createTemplate({ name: 'appointment_reminder', definition, idempotencyKey: 'k' });
    assert.equal(seen.length, 3);
    for (const call of seen) assert.equal(call.headers.get('x-profile-id'), 'prof-42');
  });
});

const created2 = () => ({ status: 201, body: { success: true, data: stored({ status: 'PENDING' }) } });

describe('toSentTemplate', () => {
  test('prefers the multiChannel body over sms and whatsapp', () => {
    const template = toSentTemplate({
      customer_id: 'p',
      id: 't',
      name: 'n',
      definition: { body: { multiChannel: { template: 'multi {{0:variable}}' }, sms: { template: 'sms' }, whatsapp: { template: 'wa' } } },
    });
    assert.equal(template.body, 'multi {{0:variable}}');
  });

  test('falls back to the sms body and then the whatsapp body', () => {
    assert.equal(toSentTemplate({ customer_id: 'p', id: 't', definition: { body: { sms: { template: 'sms' }, whatsapp: { template: 'wa' } } } }).body, 'sms');
    assert.equal(toSentTemplate({ customer_id: 'p', id: 't', definition: { body: { whatsapp: { template: 'wa' } } } }).body, 'wa');
  });

  test('orders variables by their index and numbers those without one by position', () => {
    const template = toSentTemplate({
      customer_id: 'p',
      id: 't',
      definition: {
        body: {
          multiChannel: {
            template: 'x',
            variables: [
              { id: 3, name: 'c', type: 'variable', props: { sample: 's' } as never },
              { id: 1, name: 'a', type: 'variable', props: { sample: 's' } as never },
            ],
          },
        },
      },
    });
    assert.deepEqual(template.variables, [
      { id: 1, name: 'a' },
      { id: 3, name: 'c' },
    ]);
  });

  test('drops variables without a name and uses defaults for missing fields', () => {
    const template = toSentTemplate({ customer_id: 'p', definition: { body: { multiChannel: { template: 'x', variables: [{ id: 0, name: '', type: 'variable', props: {} as never }] } } }, variables: ['from_list'] });
    assert.deepEqual(template.variables, [{ id: 0, name: 'from_list' }]);
    assert.equal(template.id, '');
    assert.equal(template.name, '');
    assert.equal(template.status, '');
    assert.equal(template.createdAt, null);
  });

  test('a template without a definition has no body and no variables', () => {
    assert.deepEqual(toSentTemplate({ customer_id: 'p', id: 't', name: 'n', status: 'PENDING' }), { id: 't', name: 'n', status: 'PENDING', createdAt: null, body: null, variables: [] });
  });
});

describe('requesting a US number at creation', () => {
  const withNumber = { ...input, usNumber: true };

  test('adds the exact channels.sms market next to the inherited brand and campaign', async () => {
    const { seen, client } = wire({ status: 202, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile(withNumber);
    assert.deepEqual(seen[0]?.body, {
      name: 'Maple Street Dental',
      short_name: 'Maple',
      compliance: { brand: { inherit: true }, campaign: { inherit: true } },
      channels: { sms: { country: 'US', number_type: 'TEN_DLC' } },
      billing: { inherit: true },
      sandbox: false,
    });
  });

  test('asks for one number only, with no numbers list and no area code', async () => {
    const { seen, client } = wire({ status: 202, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile(withNumber);
    const sent = JSON.stringify(seen[0]?.body?.channels);
    assert.equal(sent, '{"sms":{"country":"US","number_type":"TEN_DLC"}}');
    assert.ok(!sent.includes('numbers') && !sent.includes('area_code'));
  });

  test('leaves channels out when no number is requested', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile(input);
    assert.equal('channels' in (seen[0]?.body ?? {}), false);
  });

  test('leaves channels out when usNumber is false even with every other choice set', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile({ ...input, usNumber: false, inheritCompliance: true, billing: 'profile' });
    assert.equal(seen[0]?.body?.channels, undefined);
  });

  test('a 202 for a number request is not complete and still returns the profile id', async () => {
    const { client } = wire({ status: 202, body: profile });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.createProfile(withNumber), { profileId: 'prof-9', complete: false });
  });

  test('a 201 for a number request is complete', async () => {
    const { client } = wire({ status: 201, body: profile });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.createProfile(withNumber), { profileId: 'prof-9', complete: true });
  });

  test('the idempotency key is the one given for the attempt', async () => {
    const { seen, client } = wire({ status: 202, body: profile }, { status: 202, body: profile });
    const sent = createSent({ sandbox: false }, client);
    await sent.organization.createProfile({ ...withNumber, idempotencyKey: 'tenant-t1-create-1' });
    await sent.organization.createProfile({ ...withNumber, idempotencyKey: 'tenant-t1-create-2' });
    assert.deepEqual(seen.map((call) => call.headers.get('idempotency-key')), ['tenant-t1-create-1', 'tenant-t1-create-2']);
  });

  test('the request carries no profile header', async () => {
    const { seen, client } = wire({ status: 202, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile(withNumber);
    assert.equal(seen[0]?.headers.get('x-profile-id'), null);
  });

  test('sandbox mode keeps the channels block and sends sandbox true', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: true }, client).organization.createProfile(withNumber);
    assert.deepEqual(seen[0]?.body?.channels, { sms: { country: 'US', number_type: 'TEN_DLC' } });
    assert.equal(seen[0]?.body?.sandbox, true);
  });

  test('this layer does not add compliance on its own: the caller must ask for it', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile({ ...withNumber, inheritCompliance: false });
    assert.equal(seen[0]?.body?.compliance, undefined);
  });

  test('a 400 from Sent for the number reaches the caller as an SDK error', async () => {
    const { client } = wire({ status: 400, body: { error: { code: 'VALIDATION_001', message: 'brand is required' } } });
    await assert.rejects(createSent({ sandbox: false }, client).organization.createProfile(withNumber), (err) => err instanceof SentDm.BadRequestError);
  });
});

describe('the exact sender profile request for every option combination', () => {
  const INHERIT = { brand: { inherit: true }, campaign: { inherit: true } };
  const US_TEN_DLC = { sms: { country: 'US', number_type: 'TEN_DLC' } };
  const cases: { inheritCompliance: boolean; billing: 'organization' | 'profile'; usNumber: boolean; body: Record<string, unknown> }[] = [
    { inheritCompliance: false, billing: 'profile', usNumber: false, body: {} },
    { inheritCompliance: false, billing: 'organization', usNumber: false, body: { billing: { inherit: true } } },
    { inheritCompliance: true, billing: 'profile', usNumber: false, body: { compliance: INHERIT } },
    { inheritCompliance: true, billing: 'organization', usNumber: false, body: { compliance: INHERIT, billing: { inherit: true } } },
    { inheritCompliance: false, billing: 'profile', usNumber: true, body: { channels: US_TEN_DLC } },
    { inheritCompliance: false, billing: 'organization', usNumber: true, body: { channels: US_TEN_DLC, billing: { inherit: true } } },
    { inheritCompliance: true, billing: 'profile', usNumber: true, body: { compliance: INHERIT, channels: US_TEN_DLC } },
    { inheritCompliance: true, billing: 'organization', usNumber: true, body: { compliance: INHERIT, channels: US_TEN_DLC, billing: { inherit: true } } },
  ];

  for (const { body, ...choice } of cases) {
    test(`inheritCompliance ${choice.inheritCompliance}, billing ${choice.billing}, usNumber ${choice.usNumber}`, async () => {
      const { seen, client } = wire({ status: 201, body: profile });
      await createSent({ sandbox: false }, client).organization.createProfile({ ...input, ...choice });
      assert.equal(seen.length, 1);
      assert.equal(seen[0]?.method, 'POST');
      assert.equal(seen[0]?.path, '/v3/sender-profiles');
      assert.deepEqual(seen[0]?.body, { name: 'Maple Street Dental', short_name: 'Maple', sandbox: false, ...body });
      assert.equal(seen[0]?.headers.get('idempotency-key'), 'tenant-t1-create-1');
    });
  }

  test('a short name with a space is sent as it is', async () => {
    const { seen, client } = wire({ status: 201, body: profile });
    await createSent({ sandbox: false }, client).organization.createProfile({ ...input, shortName: 'Cedar Hill' });
    assert.equal(seen[0]?.body?.short_name, 'Cedar Hill');
  });

  for (const status of [201, 202]) {
    test(`a ${status} answer returns the profile id and is complete only for 201`, async () => {
      const { client } = wire({ status, body: profile });
      assert.deepEqual(await createSent({ sandbox: false }, client).organization.createProfile(input), { profileId: 'prof-9', complete: status === 201 });
    });
  }

  test('the api key in the answer is never logged', async () => {
    const lines: string[] = [];
    const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const name of Object.keys(original) as (keyof typeof original)[]) console[name] = (...args: unknown[]) => void lines.push(args.map(String).join(' '));
    try {
      const { client } = wire({ status: 201, body: profile }, { status: 202, body: profile });
      const sent = createSent({ sandbox: false }, client);
      await sent.organization.createProfile(input);
      await sent.organization.createProfile({ ...input, usNumber: true, idempotencyKey: 'tenant-t1-create-2' });
    } finally {
      Object.assign(console, original);
    }
    assert.equal(lines.some((line) => line.includes('profile-key-that-must-be-dropped')), false);
  });

  test('create, read and delete use only the sender profiles paths', async () => {
    const { seen, client } = wire({ status: 201, body: profile }, { status: 200, body: { data: { id: 'prof-9', name: 'Maple Street Dental' } } }, { status: 204 });
    const sent = createSent({ sandbox: false }, client);
    await sent.organization.createProfile(input);
    await sent.organization.getProfile('prof-9');
    await sent.organization.deleteProfile('prof-9');
    assert.deepEqual(seen.map((call) => `${call.method} ${call.path}`), ['POST /v3/sender-profiles', 'GET /v3/sender-profiles/prof-9', 'DELETE /v3/sender-profiles/prof-9']);
    assert.ok(seen.every((call) => !/\/v3\/profiles/.test(call.path)));
  });

  for (const [what, message] of [
    ['brand', 'Your organization has no brand to inherit'],
    ['campaign', 'Your organization has no campaign to inherit'],
  ] as const) {
    test(`a 400 saying the organization has no ${what} to inherit shows Sent's own message`, async () => {
      const { client } = wire({ status: 400, body: { error: { code: 'VALIDATION_001', message } } });
      let caught: unknown;
      try {
        await createSent({ sandbox: false }, client).organization.createProfile({ ...input, usNumber: true });
      } catch (err) {
        caught = err;
      }
      assert.ok(caught instanceof SentDm.BadRequestError);
      const explained = explainSentError(caught);
      assert.equal(explained?.status, 400);
      assert.match(explained?.message ?? '', new RegExp(message));
      assert.equal(explained?.fix, NO_INHERIT_FIX);
    });
  }
});

describe('organization read calls', () => {
  test('me reads the organization name without a profile id', async () => {
    const { seen, client } = wire({ status: 200, body: { success: true, data: { id: 'org-1', name: 'Northwind Messaging', type: 'organization' } } });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.me(), { name: 'Northwind Messaging' });
    assert.equal(seen[0]?.method, 'GET');
    assert.match(seen[0]?.path ?? '', /\/me$/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), null);
  });

  test('me gives a null name when Sent sends none', async () => {
    const { client } = wire({ status: 200, body: { success: true, data: {} } });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.me(), { name: null });
  });

  test('channels reads the organization state without a profile id', async () => {
    const { seen, client } = wire({ status: 200, body: { success: true, data: { sms: [{ country: 'US', number_type: 'TEN_DLC', compliance: { brand: { inherit: false }, campaigns: [] } }] } } });
    const state = await createSent({ sandbox: false }, client).organization.channels();
    assert.equal(state.sms?.[0]?.country, 'US');
    assert.match(seen[0]?.path ?? '', /\/channels$/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), null);
  });

  test('channels answers an empty state when Sent sends no data', async () => {
    const { client } = wire({ status: 200, body: { success: true, data: null } });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.channels(), {});
  });

  test('listWebhooks maps the real field names and sends no profile id', async () => {
    const { seen, client } = wire({
      status: 200,
      body: {
        success: true,
        data: {
          webhooks: [
            { id: 'w1', endpoint_url: 'https://app.example.com/webhooks/sent', event_types: ['message'], is_inheritable: true, is_active: true, webhook_version: 2 },
            { id: 'w2', endpoint_url: 'https://old.example.com/webhooks/sent', event_types: ['contact'], is_inheritable: false, is_active: false },
          ],
          pagination: { page: 1, page_size: 50, total_count: 2, total_pages: 1, has_more: false },
        },
      },
    });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.listWebhooks(), [
      { url: 'https://app.example.com/webhooks/sent', eventTypes: ['message'], inheritable: true, active: true },
      { url: 'https://old.example.com/webhooks/sent', eventTypes: ['contact'], inheritable: false, active: false },
    ]);
    assert.match(seen[0]?.path ?? '', /\/webhooks$/);
    assert.match(seen[0]?.search ?? '', /page_size=50/);
    assert.equal(seen[0]?.headers.get('x-profile-id'), null);
  });

  test('listWebhooks treats missing fields as no events, not inheritable and active', async () => {
    const { client } = wire({ status: 200, body: { success: true, data: { webhooks: [{ endpoint_url: 'https://app.example.com/webhooks/sent' }] } } });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.listWebhooks(), [
      { url: 'https://app.example.com/webhooks/sent', eventTypes: [], inheritable: false, active: true },
    ]);
  });

  test('listWebhooks skips a webhook without an address', async () => {
    const { client } = wire({ status: 200, body: { success: true, data: { webhooks: [{ id: 'w1' }] } } });
    assert.deepEqual(await createSent({ sandbox: false }, client).organization.listWebhooks(), []);
  });

  test('listWebhooks follows the pages', async () => {
    const page = (n: number, hasMore: boolean) => ({
      status: 200,
      body: { success: true, data: { webhooks: [{ endpoint_url: `https://h${n}.example.com/webhooks/sent` }], pagination: { page: n, has_more: hasMore } } },
    });
    const { seen, client } = wire(page(1, true), page(2, false));
    const found = await createSent({ sandbox: false }, client).organization.listWebhooks();
    assert.deepEqual(found.map((w) => w.url), ['https://h1.example.com/webhooks/sent', 'https://h2.example.com/webhooks/sent']);
    assert.equal(seen.length, 2);
    assert.match(seen[1]?.search ?? '', /page=2/);
  });

  test('a rejected read throws so the setup check can mark its item pending', async () => {
    const { client } = wire({ status: 401, body: { success: false, error: { code: 'AUTH_001', message: 'Invalid key' } } });
    await assert.rejects(createSent({ sandbox: false }, client).organization.me());
  });
});
