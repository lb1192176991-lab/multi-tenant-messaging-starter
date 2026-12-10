import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import type { Readiness, TemplateView } from '../lib/client/types';
import { type Actor, type Body, createHarness, type Harness, sentError, type TenantActor } from './helpers';

const GOOD = 'Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.';
const CONFIRMED = 'Hi {{customer_name}}, your visit with {{business_name}} on {{visit_time}} is confirmed. We look forward to seeing you.';
const PHONE = '+15550100111';
const VALUES = { customer_name: 'Emily', business_name: 'Maple Street Dental', visit_time: 'Friday at 3 pm' };
const RENDERED = 'Hi Emily, this is a reminder from Maple Street Dental about your visit on Friday at 3 pm. Please call us if you need to change it.';

// Creating a tenant reads its templates once, so a template added at Sent afterwards shows once that cache has expired.
function seed(h: Harness, profileId: string, name: string, body: string, status = 'APPROVED') {
  const template = h.sent.seedTemplate(profileId, name, body, status);
  h.clock.advance(61_000);
  return template;
}

async function setup(env: Record<string, string> = {}) {
  const h = await createHarness({ env });
  const tenant = await h.tenant();
  const template = seed(h, tenant.profileId as string, 'appointment_reminder', GOOD);
  return { h, tenant, template };
}

const sendTemplate = (who: Actor, templateId: string, extra: Record<string, unknown> = {}) =>
  who.call('POST', '/api/tenant/messages', { phones: [PHONE], templateId, parameters: VALUES, ...extra });

describe('GET /api/tenant/templates', () => {
  test('a new tenant has no templates, because the system templates are hidden', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('GET', '/api/tenant/templates');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { templates: [] });
  });

  test('lists a template with its readable body, variables and status', async () => {
    const { tenant, template } = await setup();
    const res = await tenant.call('GET', '/api/tenant/templates');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.templates, [
      {
        id: template.id,
        name: 'appointment_reminder',
        status: 'APPROVED',
        body: GOOD,
        variables: ['customer_name', 'business_name', 'visit_time'],
        createdAt: template.createdAt,
      },
    ]);
  });

  test('the Sent call names the profile of the signed in tenant', async () => {
    const { h, tenant } = await setup();
    await tenant.call('GET', '/api/tenant/templates');
    const calls = h.sent.of('listTemplates');
    assert.ok(calls.length >= 1);
    assert.ok(calls.every((call) => call.profileId === tenant.profileId));
  });

  test('a query string cannot choose another profile', async () => {
    const h = await createHarness();
    const a = await h.tenant();
    const b = await h.tenant();
    seed(h, b.profileId as string, 'other_tenant', GOOD);
    const res = await a.call('GET', `/api/tenant/templates?profileId=${b.profileId}&x-profile-id=${b.profileId}`);
    assert.deepEqual(res.body, { templates: [] });
  });

  test('each tenant sees only the templates of its own profile', async () => {
    const h = await createHarness();
    const a = await h.tenant();
    const b = await h.tenant();
    seed(h, a.profileId as string, 'for_tenant_a', GOOD);
    seed(h, b.profileId as string, 'for_tenant_b', CONFIRMED);
    assert.deepEqual((await a.call('GET', '/api/tenant/templates')).body.templates.map((t: TemplateView) => t.name), ['for_tenant_a']);
    assert.deepEqual((await b.call('GET', '/api/tenant/templates')).body.templates.map((t: TemplateView) => t.name), ['for_tenant_b']);
  });

  test('is cached for 60 seconds', async () => {
    const { h, tenant } = await setup();
    await tenant.call('GET', '/api/tenant/templates');
    const before = h.sent.of('listTemplates').length;
    await tenant.call('GET', '/api/tenant/templates');
    assert.equal(h.sent.of('listTemplates').length, before);
    h.clock.advance(61_000);
    await tenant.call('GET', '/api/tenant/templates');
    assert.equal(h.sent.of('listTemplates').length, before + 1);
  });

  test('a Sent failure is reported with its explanation', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.clock.advance(61_000);
    h.sent.failNext('listTemplates', sentError(429, 'RATE_001', 'Slow down'));
    const res = await tenant.call('GET', '/api/tenant/templates');
    assert.equal(res.status, 429);
    assert.match(res.body.error, /rate limiting/);
  });

  test('a tenant whose profile was never created gets 409', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile');
    const failed = await h.createTenant();
    const operator = await h.signInOperator();
    const reset = await operator.call('POST', `/api/operator/tenants/${failed.body.tenant.id}/reset-password`, {});
    const owner = h.actor();
    await owner.call('POST', '/api/tenant/login', { email: failed.body.tenant.ownerEmail, password: reset.body.ownerPassword });
    const res = await owner.call('GET', '/api/tenant/templates');
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'not_provisioned');
    assert.equal((await owner.call('POST', '/api/tenant/templates', { name: 'reminder_one', body: GOOD })).status, 409);
    assert.equal(h.sent.of('listTemplates').length, 0);
  });

  test('other methods answer 404', async () => {
    const { tenant } = await setup();
    assert.equal((await tenant.call('DELETE', '/api/tenant/templates')).status, 404);
    assert.equal((await tenant.call('PATCH', '/api/tenant/templates', {})).status, 404);
    assert.equal((await tenant.call('GET', '/api/tenant/templates/abc')).status, 404);
  });

  test('in sandbox mode the list is empty and Sent is not called', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    const tenant = await h.tenant();
    const res = await tenant.call('GET', '/api/tenant/templates');
    assert.deepEqual(res.body, { templates: [] });
    assert.equal(h.sent.of('listTemplates').length, 0);
  });
});

describe('POST /api/tenant/templates', () => {
  test('creates a template, answers 201 with the view and a PENDING status', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    assert.equal(res.status, 201);
    assert.equal(res.body.name, 'appointment_reminder');
    assert.equal(res.body.status, 'PENDING');
    assert.equal(res.body.body, GOOD);
    assert.deepEqual(res.body.variables, ['customer_name', 'business_name', 'visit_time']);
  });

  test('the Sent request carries the profile of the tenant and a multiChannel definition', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    const [call] = h.sent.of('createTemplate');
    assert.equal(call?.profileId, tenant.profileId);
    assert.match(call?.idempotencyKey ?? '', /^tenant-template-/);
    const input = call?.input as { definition: { body: Record<string, unknown> } } | undefined;
    assert.deepEqual(Object.keys(input?.definition.body ?? {}), ['multiChannel']);
  });

  test('a profile id in the body is ignored', async () => {
    const h = await createHarness();
    const a = await h.tenant();
    const b = await h.tenant();
    await a.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD, profileId: b.profileId, 'x-profile-id': b.profileId });
    assert.equal(h.sent.of('createTemplate')[0]?.profileId, a.profileId);
    assert.deepEqual((await b.call('GET', '/api/tenant/templates')).body.templates, []);
  });

  test('the new template shows in the next list without waiting for the cache', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.deepEqual((await tenant.call('GET', '/api/tenant/templates')).body.templates, []);
    await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    const list = (await tenant.call('GET', '/api/tenant/templates')).body.templates;
    assert.deepEqual(list.map((t: TemplateView) => [t.name, t.status]), [['appointment_reminder', 'PENDING']]);
  });

  test('a template of one tenant is not created in the profile of another', async () => {
    const h = await createHarness();
    const a = await h.tenant();
    const b = await h.tenant();
    await a.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    assert.deepEqual((await b.call('GET', '/api/tenant/templates')).body.templates, []);
    assert.equal(h.sent.templatesOf(b.profileId as string).length, 3);
  });

  test('a bad name is a 400 and Sent is not called', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/templates', { name: 'Appointment Reminder', body: GOOD });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'invalid_template');
    assert.match(res.body.error, /3 to 40 characters/);
    assert.equal(h.sent.of('createTemplate').length, 0);
  });

  test('a body that breaks the rules is a 400 with every problem in the message', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: 'Hi {{A}} {{b}}' });
    assert.equal(res.status, 400);
    assert.ok(res.body.problems.length >= 2);
    assert.match(res.body.error, /not a valid variable/);
    assert.equal(h.sent.of('createTemplate').length, 0);
  });

  test('a body that is not an object is a 400', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    assert.equal((await tenant.call('POST', '/api/tenant/templates', '[1,2]')).status, 400);
    assert.equal((await tenant.call('POST', '/api/tenant/templates', 'not json')).status, 400);
    assert.equal((await tenant.call('POST', '/api/tenant/templates', {})).status, 400);
  });

  test('a Sent 400 with details is one readable message', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    h.sent.failNext('createTemplate', sentError(400, 'VALIDATION_001', 'Validation failed', { definition: ['Body must have either multiChannel OR both sms and whatsapp channels'] }));
    const res = await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    assert.equal(res.status, 400);
    assert.equal(res.body.code, 'template_rejected');
    assert.equal(res.body.error, 'Sent did not accept the template. Validation failed. Body must have either multiChannel OR both sms and whatsapp channels.');
  });

  test('the same name twice is a 409', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    const again = await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: CONFIRMED });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'template_conflict');
  });

  test('a cross site write is refused', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD }, { origin: 'https://evil.example' });
    assert.equal(res.status, 403);
    assert.equal(h.sent.of('createTemplate').length, 0);
  });

  test('in sandbox mode it answers 409 sandbox', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    const tenant = await h.tenant();
    const res = await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'sandbox');
    assert.match(res.body.fix, /SENT_SANDBOX=false/);
  });
});

describe('sending with a template', () => {
  test('sends to Sent with the template name and the values under the profile of the tenant', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id);
    assert.equal(res.status, 202);
    assert.equal(res.body.accepted, 1);
    const [call] = h.sent.of('send');
    assert.equal(call?.profileId, tenant.profileId);
    const input = call?.input as { to: string; template?: { name: string; parameters: Record<string, string> }; text?: string };
    assert.equal(input.to, PHONE);
    assert.deepEqual(input.template, { name: 'appointment_reminder', parameters: VALUES });
    assert.equal(input.text, undefined);
  });

  test('stores and returns the text Sent rendered', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id);
    assert.equal(res.body.messages[0].body, RENDERED);
    const row = await h.store.getMessage(tenant.id, (await h.store.listMessages(tenant.id, { limit: 1 }))[0]?.id as string);
    assert.equal(row?.body, RENDERED);
    assert.equal(row?.status, 'queued');
    assert.equal(row?.sentMessageId, 'sm-1');
  });

  test('prefers the text Sent rendered over the local render', async () => {
    const { h, tenant, template } = await setup();
    await tenant.call('GET', '/api/tenant/templates');
    const stored = h.sent.templatesOf(tenant.profileId as string).find((t) => t.id === template.id);
    if (stored) stored.body = 'Hello {{0:variable}}, a changed reminder from {{1:variable}} for {{2:variable}} today.';
    const res = await sendTemplate(tenant, template.id);
    assert.equal(res.body.messages[0].body, 'Hello Emily, a changed reminder from Maple Street Dental for Friday at 3 pm today.');
  });

  test('renders the text itself when Sent answers without it', async () => {
    const { h, tenant, template } = await setup();
    h.sent.sendWithoutBody = true;
    const res = await sendTemplate(tenant, template.id);
    assert.equal(res.status, 202);
    assert.equal(res.body.messages[0].body, RENDERED);
  });

  test('the message row exists before Sent is called', async () => {
    const { h, tenant, template } = await setup();
    const gate = h.sent.gate('send');
    const pending = sendTemplate(tenant, template.id);
    await gate.entered;
    const rows = await h.store.listMessages(tenant.id, { limit: 10 });
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.body, RENDERED);
    assert.equal(rows[0]?.sentMessageId, null);
    gate.release();
    assert.equal((await pending).status, 202);
  });

  test('every message has its own idempotency key and a retry of the same row would reuse it', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id, { phones: [PHONE, '+15550100112'] });
    assert.equal(res.body.accepted, 2);
    const keys = h.sent.of('send').map((call) => call.idempotencyKey);
    const ids = res.body.messages.map((m: { id: string }) => m.id);
    assert.deepEqual([...keys].sort(), ids.map((id: string) => `tenant-${tenant.id}-msg-${id}`).sort());
    assert.equal(new Set(keys).size, 2);
  });

  test('the same template and values can go to a contact and a phone number', async () => {
    const { tenant, template } = await setup();
    const contact = (await tenant.call('POST', '/api/tenant/contacts', { name: 'Dana Lee', phone: '+15550100201' })).body;
    const res = await tenant.call('POST', '/api/tenant/messages', { contactIds: [contact.id], phones: [PHONE], templateId: template.id, parameters: VALUES });
    assert.equal(res.status, 202);
    assert.deepEqual(res.body.messages.map((m: { contactName: string | null }) => m.contactName).sort(), ['Dana Lee', null]);
  });

  test('trims nothing from the values and passes them as given', async () => {
    const { h, tenant, template } = await setup();
    await sendTemplate(tenant, template.id, { parameters: { ...VALUES, customer_name: 'Emily  Carter' } });
    const input = h.sent.of('send')[0]?.input as { template: { parameters: Record<string, string> } };
    assert.equal(input.template.parameters.customer_name, 'Emily  Carter');
  });

  test('a value with replacement patterns is rendered literally', async () => {
    const { h, tenant, template } = await setup();
    h.sent.sendWithoutBody = true;
    const res = await sendTemplate(tenant, template.id, { parameters: { ...VALUES, customer_name: '$& $1' } });
    assert.match(res.body.messages[0].body, /^Hi \$& \$1, this is/);
  });

  test('two sends within a minute read the templates once', async () => {
    const { h, tenant, template } = await setup();
    const before = h.sent.of('listTemplates').length;
    await sendTemplate(tenant, template.id);
    await sendTemplate(tenant, template.id);
    assert.equal(h.sent.of('listTemplates').length, before + 1);
  });

  test('a template that is still PENDING is refused with 409 and nothing is stored or sent', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const created = (await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD })).body;
    const res = await sendTemplate(tenant, created.id);
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'template_not_approved');
    assert.match(res.body.error, /appointment_reminder is still waiting for review.*Only approved templates can be sent/);
    assert.match(res.body.fix, /review finishes/);
    assert.equal(h.sent.of('send').length, 0);
    assert.equal((await h.store.listMessages(tenant.id, { limit: 10 })).length, 0);
  });

  test('a REJECTED template and any other status are refused with 409', async () => {
    const { h, tenant } = await setup();
    const rejected = seed(h, tenant.profileId as string, 'old_reminder', GOOD, 'REJECTED');
    const paused = seed(h, tenant.profileId as string, 'paused_reminder', GOOD, 'PAUSED');
    const first = await sendTemplate(tenant, rejected.id);
    assert.equal(first.status, 409);
    assert.match(first.body.error, /rejected/);
    const second = await sendTemplate(tenant, paused.id);
    assert.equal(second.status, 409);
    assert.match(second.body.error, /not approved/);
    assert.equal(h.sent.of('send').length, 0);
  });

  test('once Sent approves the template and the cache expires, it can be sent', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const created = (await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD })).body;
    assert.equal((await sendTemplate(tenant, created.id)).status, 409);
    h.sent.setTemplateStatus(tenant.profileId as string, created.id, 'APPROVED');
    h.clock.advance(61_000);
    assert.equal((await sendTemplate(tenant, created.id)).status, 202);
  });

  test('an unknown template id is a 404', async () => {
    const { h, tenant } = await setup();
    const res = await sendTemplate(tenant, 'does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.body.error, 'Template not found.');
    assert.equal(h.sent.of('send').length, 0);
  });

  test("another tenant's template id is a 404 identical to a missing one", async () => {
    const { h, tenant } = await setup();
    const other = await h.tenant();
    const foreign = seed(h, other.profileId as string, 'their_template', GOOD);
    const res = await sendTemplate(tenant, foreign.id);
    const missing = await sendTemplate(tenant, 'does-not-exist');
    assert.equal(res.status, 404);
    assert.equal(res.text, missing.text);
    assert.equal(h.sent.of('send').length, 0);
    assert.equal((await h.store.listMessages(tenant.id, { limit: 10 })).length, 0);
  });

  test("another tenant's template cannot be used by name either", async () => {
    const { h, tenant } = await setup();
    const other = await h.tenant();
    seed(h, other.profileId as string, 'their_template', GOOD);
    const res = await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], templateId: 'their_template', parameters: VALUES });
    assert.equal(res.status, 404);
  });

  test('a system template of the profile cannot be sent', async () => {
    const { h, tenant } = await setup();
    const system = h.sent.templatesOf(tenant.profileId as string)[0];
    const res = await sendTemplate(tenant, system?.id ?? '', { parameters: {} });
    assert.equal(res.status, 404);
    assert.equal(h.sent.of('send').length, 0);
  });

  test('a missing variable is a 400 that names it, and nothing is stored or sent', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id, { parameters: { customer_name: 'Emily' } });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Fill in every variable\. Missing: business_name, visit_time\./);
    assert.equal(h.sent.of('send').length, 0);
    assert.equal((await h.store.listMessages(tenant.id, { limit: 10 })).length, 0);
  });

  test('no parameters at all is a 400 that lists every variable', async () => {
    const { tenant, template } = await setup();
    const res = await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], templateId: template.id });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Missing: customer_name, business_name, visit_time/);
  });

  test('an empty or blank value is a 400', async () => {
    const { tenant, template } = await setup();
    for (const value of ['', '   ']) {
      const res = await sendTemplate(tenant, template.id, { parameters: { ...VALUES, visit_time: value } });
      assert.equal(res.status, 400, JSON.stringify(value));
      assert.match(res.body.error, /Enter a value for visit_time/);
    }
  });

  test('a value of 200 characters is accepted and 201 is refused', async () => {
    const { tenant, template } = await setup();
    assert.equal((await sendTemplate(tenant, template.id, { parameters: { ...VALUES, visit_time: 'a'.repeat(200) } })).status, 202);
    const res = await sendTemplate(tenant, template.id, { parameters: { ...VALUES, visit_time: 'a'.repeat(201) } });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /at most 200/);
  });

  test('control characters and line breaks in a value are refused', async () => {
    const { tenant, template } = await setup();
    for (const value of ['a\u0000b', 'a\u0007b', 'a\nb', 'a\u007fb']) {
      assert.equal((await sendTemplate(tenant, template.id, { parameters: { ...VALUES, visit_time: value } })).status, 400, JSON.stringify(value));
    }
  });

  test('a value that is not text is a 400', async () => {
    const { tenant, template } = await setup();
    for (const value of [5, null, true, { a: 1 }, ['x']]) {
      assert.equal((await sendTemplate(tenant, template.id, { parameters: { ...VALUES, visit_time: value } })).status, 400, JSON.stringify(value));
    }
  });

  test('a variable the template does not declare is a 400', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id, { parameters: { ...VALUES, coupon: 'SAVE10' } });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /has no variable named coupon/);
    assert.equal(h.sent.of('send').length, 0);
  });

  test('parameters that are not an object are a 400', async () => {
    const { tenant, template } = await setup();
    for (const parameters of ['Emily', ['Emily'], 5]) {
      assert.equal((await sendTemplate(tenant, template.id, { parameters })).status, 400, JSON.stringify(parameters));
    }
  });

  test('too many parameters are a 400', async () => {
    const { tenant, template } = await setup();
    const parameters = Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`v${i}`, 'x']));
    assert.equal((await sendTemplate(tenant, template.id, { parameters })).status, 400);
  });

  test('a template id that is not a string, is empty or is too long is a 400', async () => {
    const { tenant } = await setup();
    for (const templateId of [5, '', 'x'.repeat(101), ['a'], {}]) {
      const res = await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], templateId, parameters: VALUES });
      assert.equal(res.status, 400, JSON.stringify(templateId));
    }
  });

  test('text together with a template is a 400', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id, { text: 'Hello' });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /either text or a template, not both/);
    assert.equal(h.sent.of('send').length, 0);
  });

  test('values together with free text are a 400', async () => {
    const { tenant } = await setup();
    const res = await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], text: 'Hello', parameters: VALUES });
    assert.equal(res.status, 400);
    assert.match(res.body.error, /Values only apply when a template is chosen/);
  });

  test('neither text nor a template keeps the existing message', async () => {
    const { tenant } = await setup();
    const res = await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE] });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'Write the text to send.');
  });

  test('a bad recipient is refused before the templates are read', async () => {
    const { h, tenant, template } = await setup();
    const before = h.sent.of('listTemplates').length;
    const res = await sendTemplate(tenant, template.id, { phones: ['12345'] });
    assert.equal(res.status, 400);
    assert.equal(h.sent.of('listTemplates').length, before);
  });

  test('an unknown contact is a 404 before the templates are read', async () => {
    const { h, tenant, template } = await setup();
    const before = h.sent.of('listTemplates').length;
    const res = await sendTemplate(tenant, template.id, { phones: undefined, contactIds: ['missing'] });
    assert.equal(res.status, 404);
    assert.equal(h.sent.of('listTemplates').length, before);
  });

  test('the hourly limit counts template sends', async () => {
    const { h, tenant, template } = await setup({ SENDS_PER_HOUR_PER_TENANT: '1' });
    assert.equal((await sendTemplate(tenant, template.id)).status, 202);
    const res = await sendTemplate(tenant, template.id, { phones: ['+15550100112'] });
    assert.equal(res.status, 429);
    assert.equal(res.body.code, 'rate_limited');
    assert.equal(h.sent.of('send').length, 1);
  });

  test('the recipient limit applies to a template send', async () => {
    const { tenant, template } = await setup({ MAX_RECIPIENTS_PER_SEND: '2' });
    const phones = ['+15550100111', '+15550100112', '+15550100113'];
    assert.equal((await sendTemplate(tenant, template.id, { phones })).status, 400);
  });

  test('a duplicate phone is sent once and reported as skipped', async () => {
    const { h, tenant, template } = await setup();
    const res = await sendTemplate(tenant, template.id, { phones: [PHONE, PHONE] });
    assert.equal(res.status, 202);
    assert.equal(h.sent.of('send').length, 1);
  });

  test('a failure to read the templates is explained and nothing is stored', async () => {
    const { h, tenant, template } = await setup();
    h.clock.advance(61_000);
    h.sent.failNext('listTemplates', sentError(429, 'RATE_001', 'Slow down'));
    const res = await sendTemplate(tenant, template.id);
    assert.equal(res.status, 429);
    assert.equal(h.sent.of('send').length, 0);
    assert.equal((await h.store.listMessages(tenant.id, { limit: 10 })).length, 0);
  });

  test('Sent refusing the number stores the message as failed with the real reason and the local text', async () => {
    const { h, tenant, template } = await setup();
    h.sent.failSendTo(PHONE, sentError(400, 'VALIDATION_002', 'Invalid phone number'));
    const res = await sendTemplate(tenant, template.id);
    assert.equal(res.status, 202);
    assert.equal(res.body.accepted, 0);
    const message = res.body.messages[0];
    assert.equal(message.status, 'failed');
    assert.equal(message.reasonCode, 'VALIDATION_002');
    assert.match(message.reason, /Invalid phone number/);
    assert.equal(message.body, RENDERED);
  });

  test('in sandbox mode a template send is a 404 and free text still works', async () => {
    const h = await createHarness({ env: { SENT_SANDBOX: 'true' } });
    const tenant = await h.tenant();
    assert.equal((await sendTemplate(tenant, 'tpl-1')).status, 404);
    assert.equal((await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], text: 'Hello' })).status, 202);
  });

  test('a send for a tenant without a profile is refused like before', async () => {
    const h = await createHarness();
    h.sent.failNext('createProfile');
    const failed = await h.createTenant();
    const operator = await h.signInOperator();
    const reset = await operator.call('POST', `/api/operator/tenants/${failed.body.tenant.id}/reset-password`, {});
    const owner = h.actor();
    await owner.call('POST', '/api/tenant/login', { email: failed.body.tenant.ownerEmail, password: reset.body.ownerPassword });
    const res = await owner.call('POST', '/api/tenant/messages', { phones: [PHONE], templateId: 'x', parameters: {} });
    assert.equal(res.status, 409);
    assert.equal(res.body.code, 'not_provisioned');
  });
});

describe('free text still works', () => {
  test('a text send goes to Sent as text with no template and stores the typed text', async () => {
    const { h, tenant } = await setup();
    const res = await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], text: 'See you at 3pm.' });
    assert.equal(res.status, 202);
    const input = h.sent.of('send')[0]?.input as { text?: string; template?: unknown };
    assert.equal(input.text, 'See you at 3pm.');
    assert.equal(input.template, undefined);
    assert.equal(res.body.messages[0].body, 'See you at 3pm.');
  });

  test('a text send does not read the templates', async () => {
    const { h, tenant } = await setup();
    const before = h.sent.of('listTemplates').length;
    await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], text: 'See you at 3pm.' });
    assert.equal(h.sent.of('listTemplates').length, before);
  });

  test('the text Sent might echo back never replaces the typed text', async () => {
    const { h, tenant } = await setup();
    const res = await h.sendText(tenant, PHONE, 'Typed text');
    assert.equal(res.body, 'Typed text');
  });
});

describe('the reasons Sent gives for a blocked message', () => {
  async function blockedMessage(h: Harness, tenant: TenantActor, messageId: string, code: string, reason: string) {
    const hook = await h.webhook(h.statusEvent(tenant.profileId, messageId, 'blocked', { reason_code: code, reason }));
    assert.equal(hook.status, 200);
    const page = await tenant.call('GET', '/api/tenant/messages');
    return page.body.items.find((item: Body) => item.status === 'blocked');
  }

  test('free text outside a conversation shows the reason and the fix', async () => {
    const { h, tenant } = await setup();
    await tenant.call('POST', '/api/tenant/messages', { phones: [PHONE], text: 'Hello' });
    const message = await blockedMessage(h, tenant, 'sm-1', 'CONVERSATION_TEMPLATE_REQUIRED', 'Only a template message can be sent outside an open conversation window');
    assert.equal(message.reasonCode, 'CONVERSATION_TEMPLATE_REQUIRED');
    assert.equal(message.reason, 'Only a template message can be sent outside an open conversation window');
    assert.match(message.fix, /Send with an approved template/);
    assert.match(message.fix, /after the contact has replied/);
  });

  test('a template that is not approved shows the reason and the fix', async () => {
    const { h, tenant, template } = await setup();
    await sendTemplate(tenant, template.id);
    const message = await blockedMessage(h, tenant, 'sm-1', 'BUSINESS_005', 'The template cannot be used for sending: it is not approved, not approved in the message\'s language, or the channel paused or disabled it over low quality');
    assert.equal(message.reasonCode, 'BUSINESS_005');
    assert.match(message.fix, /not approved yet/);
    assert.match(message.fix, /Templates page/);
    assert.equal(message.body, RENDERED);
  });
});

describe('the templates item of the checklist', () => {
  const item = (readiness: Readiness) => readiness.items.find((i) => i.id === 'templates');

  test('a new tenant has the item blocked, with the fix and the code', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const readiness: Readiness = (await tenant.call('GET', '/api/tenant/readiness')).body;
    assert.equal(item(readiness)?.state, 'blocked');
    assert.equal(item(readiness)?.code, 'CONVERSATION_TEMPLATE_REQUIRED');
    assert.match(item(readiness)?.fix ?? '', /Templates page/);
  });

  test('it is pending after a template was created and done once it is approved', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const created = (await tenant.call('POST', '/api/tenant/templates', { name: 'appointment_reminder', body: GOOD })).body;
    assert.equal(item((await tenant.call('GET', '/api/tenant/readiness')).body)?.state, 'pending');
    h.sent.setTemplateStatus(tenant.profileId as string, created.id, 'APPROVED');
    h.clock.advance(61_000);
    assert.equal(item((await tenant.call('GET', '/api/tenant/readiness')).body)?.state, 'done');
  });

  test('it never changes canSendHome or the tenant status', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const readiness: Readiness = (await tenant.call('GET', '/api/tenant/readiness')).body;
    assert.equal(item(readiness)?.state, 'blocked');
    assert.equal(readiness.canSendHome, true);
    const detail = await (await h.signInOperator()).call('GET', `/api/operator/tenants/${tenant.id}`);
    assert.equal(detail.body.status, 'ready');
  });

  test('a failure to read the templates shows the item as pending and does not fail the checklist', async () => {
    const h = await createHarness();
    h.sent.failAlways('listTemplates', sentError(500, 'INTERNAL_001', 'down'));
    const tenant = await h.tenant();
    const res = await tenant.call('GET', '/api/tenant/readiness');
    assert.equal(res.status, 200);
    assert.equal(item(res.body)?.state, 'pending');
    assert.match(item(res.body)?.detail ?? '', /Could not read templates/);
    assert.equal(res.body.canSendHome, true);
    const detail = await (await h.signInOperator()).call('GET', `/api/operator/tenants/${tenant.id}`);
    assert.equal(detail.body.status, 'ready');
  });

  test('the operator refresh reads the templates again', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    const operator = await h.signInOperator();
    const before = h.sent.of('listTemplates').length;
    const res = await operator.call('POST', `/api/operator/tenants/${tenant.id}/refresh`, {});
    assert.equal(res.status, 200);
    assert.equal(h.sent.of('listTemplates').length, before + 1);
    assert.ok(res.body.readiness.items.some((i: { id: string }) => i.id === 'templates'));
  });

  test('deleting a tenant drops its template cache', async () => {
    const h = await createHarness();
    const tenant = await h.tenant();
    await tenant.call('GET', '/api/tenant/templates');
    const operator = await h.signInOperator();
    const removed = await operator.call('DELETE', `/api/operator/tenants/${tenant.id}`);
    assert.equal(removed.status, 200);
    assert.equal((await tenant.call('GET', '/api/tenant/templates')).status, 401);
  });
});
