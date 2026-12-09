import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, test } from 'node:test';
import {
  analyzeBody,
  BODY_MAX,
  fromSentBody,
  MAX_VALUE_LENGTH,
  normalizeBody,
  renderTemplate,
  sampleValue,
  splitVariables,
  templateNameProblem,
  toSentBody,
  tokensOf,
  valueProblem,
} from '../lib/client/template-draft';
import { DEMO_TEMPLATES, DEMO_TENANTS } from '../scripts/demo-data';
import { ApiError } from '../src/errors';
import type { SentTemplate } from '../src/sent';
import { buildDefinition, createTemplates, MAX_RETRIEVES, parseTemplateDraft, statusOf, TEMPLATES_TTL_MS, toView } from '../src/templates';
import { connectionError, DAY, FakeSent, sentError, START } from './helpers';

const GOOD = 'Hi {{customer_name}}, this is a reminder from {{business_name}} about your visit on {{visit_time}}. Please call us if you need to change it.';

const problemsOf = (body: string) => analyzeBody(body).problems;
const passes = (body: string) => assert.deepEqual(problemsOf(body), []);
const mentions = (body: string, pattern: RegExp) => assert.ok(problemsOf(body).some((problem) => pattern.test(problem)), `expected a problem matching ${pattern} in ${JSON.stringify(problemsOf(body))}`);

describe('the template body rules', () => {
  test('the example body passes and lists its variables in order', () => {
    const analysis = analyzeBody(GOOD);
    assert.deepEqual(analysis.problems, []);
    assert.deepEqual(analysis.variables, ['customer_name', 'business_name', 'visit_time']);
  });

  test('a body shorter than 20 characters is refused', () => {
    mentions('Hi {{name}} there', /at least 20/);
  });

  test('a body longer than 1000 characters is refused', () => {
    mentions(`Hello {{name}} ${'word '.repeat(220)}end`, /at most 1000/);
  });

  test('exactly 20 and exactly 1000 characters are accepted', () => {
    passes('Hello {{name}} and all');
    const filler = 'a'.repeat(BODY_MAX - 'Hello {{name}} and welcome '.length);
    const body = `Hello {{name}} and welcome ${filler}`;
    assert.equal(body.length, BODY_MAX);
    passes(body);
  });

  test('leading and trailing whitespace and newlines are trimmed, not refused', () => {
    const analysis = analyzeBody(`\n\n  ${GOOD}  \n`);
    assert.deepEqual(analysis.problems, []);
    assert.equal(analysis.body, GOOD);
  });

  test('line endings are unified to a line feed', () => {
    assert.equal(normalizeBody('one\r\ntwo\rthree'), 'one\ntwo\nthree');
  });

  test('a body without a variable is refused with an example', () => {
    mentions('This text has no variable at all in it.', /Add at least one variable, for example \{\{customer_name\}\}/);
  });

  test('eight variables are allowed and nine are refused', () => {
    const make = (count: number) => `${Array.from({ length: count }, (_, i) => `item number ${i} is {{v${i}}}`).join(', ')} and that is all`;
    passes(make(8));
    mentions(make(9), /9 variables.*at most 8/);
  });

  test('a variable name must be lowercase letters, digits and underscores starting with a letter', () => {
    for (const name of ['Customer', '1name', 'cust-name', 'cust name', 'name!']) {
      mentions(`Hello {{${name}}} and thanks for visiting us today`, /is not a valid variable/);
    }
  });

  test('a variable name of 30 characters is allowed and 31 is refused', () => {
    passes(`Hello {{${'a'.repeat(30)}}} and thanks for visiting us today`);
    mentions(`Hello {{${'a'.repeat(31)}}} and thanks for visiting us today`, /is not a valid variable/);
  });

  test('the Sent form of a variable is not accepted from a user', () => {
    mentions('Hello {{0:variable}} and thanks for visiting us today', /is not a valid variable/);
  });

  test('an empty pair of braces is refused', () => {
    mentions('Hello {{}} and thanks for visiting us today', /is not a valid variable/);
  });

  test('a stray brace is refused', () => {
    mentions('Hello {{name}} and thanks { for visiting us today', /Curly braces are only for variables/);
    mentions('Hello {{name}} and thanks } for visiting us today', /Curly braces are only for variables/);
    mentions('Hello {name} and thanks for visiting us today friend', /Curly braces are only for variables/);
  });

  test('using one variable twice is refused', () => {
    mentions('Hello {{name}} and thanks {{name}} for visiting us today', /Use each variable once\. \{\{name\}\} appears more than once/);
  });

  test('a letter must come before the first variable', () => {
    mentions('{{name}} this is a reminder about your visit tomorrow', /before the first variable/);
    mentions('123 {{name}} this is a reminder about your visit tomorrow', /before the first variable/);
  });

  test('a letter must come after the last variable and punctuation does not count', () => {
    mentions('Hello this is a reminder about your visit on {{visit_time}}.', /after the last variable/);
    mentions('Hello this is a reminder about your visit on {{visit_time}}!!!', /after the last variable/);
    mentions('Hello this is a reminder about your visit on {{visit_time}} 123', /after the last variable/);
  });

  test('trailing punctuation after real words is fine', () => {
    passes('Hello this is a reminder about your visit on {{visit_time}} ok.');
  });

  test('a body needs two words per variable plus one, not counting the variables', () => {
    mentions('Hello {{a}} and {{b}} are here', /4 words besides the variables.*at least 5/);
    passes('Hello {{a}} and {{b}} are both here');
  });

  test('punctuation alone does not count as a word', () => {
    mentions('Hi {{name}} , - ! here ...', /2 words besides the variables/);
  });

  test('two variables with only spaces between them are refused', () => {
    mentions('Hello {{first}} {{last}} and welcome to the shop today friend', /next to each other/);
    mentions('Hello {{first}}{{last}} and welcome to the shop today friend', /next to each other/);
    mentions('Hello {{first}} \n {{last}} and welcome to the shop today friend', /next to each other/);
  });

  test('two variables with a word between them are fine', () => {
    passes('Hello {{first}} and {{last}} welcome to the shop today friend');
  });

  test('more than two line breaks in a row are refused and two are fine', () => {
    mentions('Hello {{name}} and welcome.\n\n\nSee you soon at the shop today', /more than two line breaks/);
    passes('Hello {{name}} and welcome.\n\nSee you soon at the shop today friend');
  });

  test('more than four spaces in a row are refused and four are fine', () => {
    mentions('Hello {{name}}     and welcome to the shop today friend', /more than four spaces/);
    passes('Hello {{name}}    and welcome to the shop today friend');
  });

  test('control characters are refused and line breaks are fine', () => {
    mentions('Hello {{name}}\tand welcome to the shop today friend', /control characters/);
    passes('Hello {{name}}\nand welcome to the shop today friend');
  });

  test('the length at Sent counts each variable as {{0:variable}}', () => {
    const variables = Array.from({ length: 8 }, (_, i) => `{{a${i}}} and`).join(' ');
    let body = `Hello ${variables} welcome`;
    while (body.length < 995) body += ' more';
    body = body.slice(0, 1000).trimEnd();
    assert.ok(body.length <= BODY_MAX && body.length >= 990);
    mentions(body, /Sent writes each variable as \{\{0:variable\}\}.*The limit is 1024/);
  });

  test('every broken rule is reported at once', () => {
    const problems = problemsOf('Hi {{A}}\t{{A}}');
    assert.ok(problems.length >= 3, JSON.stringify(problems));
  });

  test('the problems are plain sentences without dashes', () => {
    const all = [
      ...problemsOf('x'),
      ...problemsOf('{{Bad name}} {{b}}{{b}}\n\n\n     '),
      ...problemsOf(`Hello {{name}} ${'word '.repeat(220)}end`),
    ];
    for (const problem of all) assert.ok(!/[\u2013\u2014]/.test(problem), problem);
  });
});

describe('the template name rules', () => {
  test('lowercase snake case names of 3 to 40 characters are accepted', () => {
    for (const name of ['abc', 'appointment_reminder', 'visit_confirmed', 'a1_b2', `a${'b'.repeat(39)}`]) assert.equal(templateNameProblem(name), null, name);
  });

  test('other names are refused with one explanation', () => {
    for (const name of ['ab', '', 'Appointment', '1reminder', 'appointment reminder', 'appointment-reminder', `a${'b'.repeat(40)}`, '_reminder']) {
      assert.match(templateNameProblem(name) ?? '', /3 to 40 characters/, name);
    }
  });

  test('the sent_ prefix is reserved by Sent', () => {
    assert.match(templateNameProblem('sent_welcome') ?? '', /reserved by Sent/);
    assert.match(templateNameProblem('SENT_welcome') ?? '', /reserved by Sent/);
  });
});

describe('variable conversion and rendering', () => {
  test('toSentBody numbers the variables from 0 in order', () => {
    assert.equal(toSentBody('Hi {{a}}, from {{b}} on {{c}}.', ['a', 'b', 'c']), 'Hi {{0:variable}}, from {{1:variable}} on {{2:variable}}.');
  });

  test('toSentBody leaves a token it does not know alone', () => {
    assert.equal(toSentBody('Hi {{a}} {{z}}', ['a']), 'Hi {{0:variable}} {{z}}');
  });

  test('fromSentBody maps indexes back to names', () => {
    const names = new Map([
      [0, 'customer_name'],
      [1, 'visit_time'],
    ]);
    assert.equal(fromSentBody('Hi {{0:variable}} on {{1:variable}}.', names), 'Hi {{customer_name}} on {{visit_time}}.');
  });

  test('fromSentBody names an unknown index variable_<n>', () => {
    assert.equal(fromSentBody('Hi {{7:variable}}.', new Map()), 'Hi {{variable_7}}.');
  });

  test('a body survives the round trip', () => {
    const { body, variables } = analyzeBody(GOOD);
    const back = fromSentBody(toSentBody(body, variables), new Map(variables.map((name, index) => [index, name])));
    assert.equal(back, GOOD);
  });

  test('renderTemplate fills every variable', () => {
    assert.equal(renderTemplate(GOOD, { customer_name: 'Emily', business_name: 'Maple Street Dental', visit_time: 'Friday at 3 pm' }), 'Hi Emily, this is a reminder from Maple Street Dental about your visit on Friday at 3 pm. Please call us if you need to change it.');
  });

  test('renderTemplate keeps the token of a variable without a value', () => {
    assert.equal(renderTemplate('Hi {{a}} and {{b}}', { a: 'Emily' }), 'Hi Emily and {{b}}');
  });

  test('renderTemplate does not treat replacement patterns in a value as special', () => {
    assert.equal(renderTemplate('Hi {{a}} ok', { a: "$& $1 $' $`" }), "Hi $& $1 $' $` ok");
  });

  test('renderTemplate does not read inherited properties', () => {
    assert.equal(renderTemplate('Hi {{constructor}} {{toString}}', {}), 'Hi {{constructor}} {{toString}}');
  });

  test('sampleValue gives sensible defaults and a capitalised fallback', () => {
    assert.equal(sampleValue('customer_name'), 'Emily');
    assert.equal(sampleValue('business_name'), 'Maple Street Dental');
    assert.equal(sampleValue('order_number'), 'Order number');
    assert.equal(sampleValue('x'), 'X');
  });

  test('sampleValue is never empty', () => {
    for (const name of ['a', '_', '__', 'a1', 'z'.repeat(30)]) assert.ok(sampleValue(name).length > 0, name);
  });

  test('tokensOf lists every name once, valid or not', () => {
    assert.deepEqual(tokensOf('Hi {{a}} {{Bad Name}} {{a}} {{}}'), ['a', 'Bad Name']);
  });

  test('splitVariables cuts a body into text and tokens with their positions', () => {
    assert.deepEqual(splitVariables('Hi {{a}}, ok'), [
      { at: 0, text: 'Hi ', variable: null },
      { at: 3, text: '{{a}}', variable: 'a' },
      { at: 8, text: ', ok', variable: null },
    ]);
    assert.deepEqual(splitVariables(''), []);
    assert.deepEqual(splitVariables('{{a}}'), [{ at: 0, text: '{{a}}', variable: 'a' }]);
  });
});

describe('the value rules for a send', () => {
  test('a value of 1 to 200 characters is accepted', () => {
    assert.equal(valueProblem('name', 'E'), null);
    assert.equal(valueProblem('name', 'e'.repeat(MAX_VALUE_LENGTH)), null);
  });

  test('a value that is not text, empty, blank or too long is refused', () => {
    assert.match(valueProblem('name', 5) ?? '', /must be text/);
    assert.match(valueProblem('name', '') ?? '', /Enter a value for name/);
    assert.match(valueProblem('name', '   ') ?? '', /Enter a value for name/);
    assert.match(valueProblem('name', 'e'.repeat(MAX_VALUE_LENGTH + 1)) ?? '', /at most 200/);
  });

  test('control characters and line breaks are refused', () => {
    assert.match(valueProblem('name', 'a\u0007b') ?? '', /control characters/);
    assert.match(valueProblem('name', 'a\nb') ?? '', /line breaks/);
    assert.match(valueProblem('name', 'a\u007fb') ?? '', /control characters/);
  });
});

describe('parseTemplateDraft', () => {
  const rejected = (raw: Record<string, unknown>) => {
    try {
      parseTemplateDraft(raw);
    } catch (err) {
      assert.ok(err instanceof ApiError);
      return err;
    }
    return assert.fail('expected the draft to be refused');
  };

  test('returns the trimmed name, the trimmed body and the variables', () => {
    assert.deepEqual(parseTemplateDraft({ name: ' appointment_reminder ', body: `\n${GOOD}\n` }), {
      name: 'appointment_reminder',
      body: GOOD,
      variables: ['customer_name', 'business_name', 'visit_time'],
    });
  });

  test('a bad name is a 400 invalid_template with the problem listed', () => {
    const err = rejected({ name: 'Bad Name', body: GOOD });
    assert.equal(err.status, 400);
    assert.equal(err.details.code, 'invalid_template');
    assert.match(err.message, /3 to 40 characters/);
    assert.deepEqual((err.details.extra as { problems: string[] }).problems, [err.message]);
  });

  test('a missing or non text name or body is a 400', () => {
    assert.equal(rejected({ body: GOOD }).status, 400);
    assert.equal(rejected({ name: 5, body: GOOD }).status, 400);
    assert.match(rejected({ name: 'reminder_one' }).message, /Write the text of the template/);
    assert.match(rejected({ name: 'reminder_one', body: 12 }).message, /Write the text of the template/);
  });

  test('every body problem is joined into one message and also listed', () => {
    const err = rejected({ name: 'reminder_one', body: 'Hi {{A}}' });
    const problems = (err.details.extra as { problems: string[] }).problems;
    assert.ok(problems.length >= 2);
    assert.equal(err.message, problems.join(' '));
  });
});

describe('buildDefinition', () => {
  const definition = buildDefinition({ name: 'appointment_reminder', body: GOOD, variables: ['customer_name', 'business_name', 'visit_time'] });

  test('uses a multiChannel body only, because Sent rejects an sms only body', () => {
    assert.deepEqual(Object.keys(definition.body), ['multiChannel']);
    assert.equal(definition.definitionVersion, '1.0');
  });

  test('writes the body with {{index:variable}} placeholders', () => {
    assert.equal(definition.body.multiChannel?.type, 'text');
    assert.equal(definition.body.multiChannel?.template, 'Hi {{0:variable}}, this is a reminder from {{1:variable}} about your visit on {{2:variable}}. Please call us if you need to change it.');
  });

  test('declares one variable per placeholder with an id, a name and a sample', () => {
    assert.deepEqual(definition.body.multiChannel?.variables, [
      { id: 0, name: 'customer_name', type: 'variable', props: { variableType: 'text', sample: 'Emily' } },
      { id: 1, name: 'business_name', type: 'variable', props: { variableType: 'text', sample: 'Maple Street Dental' } },
      { id: 2, name: 'visit_time', type: 'variable', props: { variableType: 'text', sample: 'Friday at 3 pm' } },
    ]);
  });

  test('a variable has no media fields in its props', () => {
    for (const variable of definition.body.multiChannel?.variables ?? []) assert.deepEqual(Object.keys(variable.props).sort(), ['sample', 'variableType']);
  });
});

describe('statusOf and toView', () => {
  test('maps the Sent statuses and anything else to OTHER', () => {
    assert.equal(statusOf('PENDING'), 'PENDING');
    assert.equal(statusOf('APPROVED'), 'APPROVED');
    assert.equal(statusOf('REJECTED'), 'REJECTED');
    assert.equal(statusOf(' approved '), 'APPROVED');
    for (const other of ['', 'DRAFT', 'PAUSED', 'DISABLED', 'whatever']) assert.equal(statusOf(other), 'OTHER');
  });

  const sent = (over: Partial<SentTemplate> = {}): SentTemplate => ({
    id: 'tpl-1',
    name: 'visit_confirmed',
    status: 'APPROVED',
    createdAt: '2026-03-10T12:00:00.000Z',
    body: 'Hi {{0:variable}}, your visit on {{1:variable}} is confirmed.',
    variables: [
      { id: 0, name: 'customer_name' },
      { id: 1, name: 'visit_time' },
    ],
    ...over,
  });

  test('turns the Sent body into the readable one with the variable names', () => {
    assert.deepEqual(toView(sent()), {
      id: 'tpl-1',
      name: 'visit_confirmed',
      status: 'APPROVED',
      body: 'Hi {{customer_name}}, your visit on {{visit_time}} is confirmed.',
      variables: ['customer_name', 'visit_time'],
      createdAt: '2026-03-10T12:00:00.000Z',
    });
  });

  test('maps variables by their index and not by their position', () => {
    const view = toView(sent({ body: 'Hi {{5:variable}}, on {{2:variable}} ok', variables: [{ id: 2, name: 'visit_time' }, { id: 5, name: 'customer_name' }] }));
    assert.equal(view.body, 'Hi {{customer_name}}, on {{visit_time}} ok');
    assert.deepEqual(view.variables, ['customer_name', 'visit_time']);
  });

  test('a template without a readable body has an empty body and its declared variables', () => {
    const view = toView(sent({ body: null }));
    assert.equal(view.body, '');
    assert.deepEqual(view.variables, ['customer_name', 'visit_time']);
  });

  test('a template that has no variables has none listed', () => {
    const view = toView(sent({ body: 'Reply STOP to opt out of these messages.', variables: [] }));
    assert.deepEqual(view.variables, []);
  });
});

describe('the template service', () => {
  const setup = (options: { sandbox?: boolean } = {}) => {
    let ms = START;
    const sent = new FakeSent();
    const service = createTemplates({ sent, config: { sandbox: options.sandbox ?? false }, now: () => ms });
    return { sent, service, advance: (by: number) => (ms += by) };
  };

  test('lists the templates of a profile as views', async () => {
    const { sent, service } = setup();
    sent.seedTemplate('prof-1', 'visit_confirmed', 'Hi {{customer_name}}, your visit on {{visit_time}} is confirmed.');
    const list = await service.list('prof-1');
    assert.equal(list.length, 1);
    assert.equal(list[0]?.name, 'visit_confirmed');
    assert.equal(list[0]?.body, 'Hi {{customer_name}}, your visit on {{visit_time}} is confirmed.');
    assert.deepEqual(list[0]?.variables, ['customer_name', 'visit_time']);
    assert.equal(list[0]?.status, 'APPROVED');
  });

  test('hides the three system Auto-Reply templates', async () => {
    const { sent, service } = setup();
    assert.deepEqual(await service.list('prof-1'), []);
    assert.deepEqual(sent.templatesOf('prof-1').map((t) => t.name), ['Auto-Reply (HELP)', 'Auto-Reply (OPT_IN)', 'Auto-Reply (OPT_OUT)']);
  });

  test('hides a name that starts with Auto-Reply in any case and keeps one that only contains it', () => {
    const { sent, service } = setup();
    sent.seedTemplate('prof-1', 'auto-reply (custom)', 'Thanks for your message {{name}} we will reply soon.');
    sent.seedTemplate('prof-1', 'my_auto_reply', 'Thanks for your message {{name}} we will reply soon.');
    return service.list('prof-1').then((list) => assert.deepEqual(list.map((t) => t.name), ['my_auto_reply']));
  });

  test('a template of another profile is never listed', async () => {
    const { sent, service } = setup();
    sent.seedTemplate('prof-2', 'other_tenant', 'Hello {{name}} and welcome to the other shop.');
    assert.deepEqual(await service.list('prof-1'), []);
    assert.deepEqual((await service.list('prof-2')).map((t) => t.name), ['other_tenant']);
    assert.deepEqual(sent.of('listTemplates').map((c) => c.profileId), ['prof-1', 'prof-2']);
  });

  test('orders the list newest first', async () => {
    const { sent, service } = setup();
    sent.seedTemplate('prof-1', 'older_one', 'Hello {{name}} and welcome to the shop.', 'APPROVED', new Date(START - 2 * DAY).toISOString());
    sent.seedTemplate('prof-1', 'newer_one', 'Hello {{name}} and welcome to the shop.', 'APPROVED', new Date(START - DAY).toISOString());
    assert.deepEqual((await service.list('prof-1')).map((t) => t.name), ['newer_one', 'older_one']);
  });

  test('caches the list for 60 seconds', async () => {
    const { sent, service, advance } = setup();
    const first = await service.list('prof-1');
    advance(TEMPLATES_TTL_MS - 1);
    assert.equal(await service.list('prof-1'), first);
    assert.equal(sent.of('listTemplates').length, 1);
    advance(1);
    await service.list('prof-1');
    assert.equal(sent.of('listTemplates').length, 2);
  });

  test('the cache is per profile', async () => {
    const { sent, service } = setup();
    await service.list('prof-1');
    await service.list('prof-2');
    await service.list('prof-1');
    assert.deepEqual(sent.of('listTemplates').map((c) => c.profileId), ['prof-1', 'prof-2']);
  });

  test('a status change shows after the cache expires', async () => {
    const { sent, service, advance } = setup();
    const template = sent.seedTemplate('prof-1', 'visit_confirmed', 'Hi {{name}}, your visit is confirmed today.', 'PENDING');
    assert.equal((await service.list('prof-1'))[0]?.status, 'PENDING');
    sent.setTemplateStatus('prof-1', template.id, 'APPROVED');
    assert.equal((await service.list('prof-1'))[0]?.status, 'PENDING');
    advance(TEMPLATES_TTL_MS);
    assert.equal((await service.list('prof-1'))[0]?.status, 'APPROVED');
  });

  test('concurrent lists of one profile share one Sent call', async () => {
    const { sent, service } = setup();
    const gate = sent.gate('listTemplates');
    const reads = Promise.all([service.list('prof-1'), service.list('prof-1')]);
    await gate.entered;
    gate.release();
    const [a, b] = await reads;
    assert.equal(sent.of('listTemplates').length, 1);
    assert.equal(a, b);
  });

  test('a failed list is not cached and is explained', async () => {
    const { sent, service } = setup();
    sent.failNext('listTemplates', sentError(429, 'RATE_001', 'Slow down'));
    await assert.rejects(service.list('prof-1'), (err) => err instanceof ApiError && err.status === 429 && /rate limiting/.test(err.message));
    assert.deepEqual(await service.list('prof-1'), []);
    assert.equal(sent.of('listTemplates').length, 2);
  });

  test('an unreachable Sent is a 503 and any other failure is a 502', async () => {
    const { sent, service } = setup();
    sent.failNext('listTemplates', connectionError());
    await assert.rejects(service.list('prof-1'), (err) => err instanceof ApiError && err.status === 503);
    sent.failNext('listTemplates', new Error('socket hang up'));
    await assert.rejects(service.list('prof-1'), (err) => err instanceof ApiError && err.status === 502 && /Reading the templates failed/.test(err.message));
    assert.ok(!(await Promise.resolve(sent.calls)).some((c) => c.method === 'retrieveTemplate'));
  });

  test('a list without bodies is completed with one retrieve per template, system templates excluded', async () => {
    const { sent, service } = setup();
    sent.listWithoutBodies = true;
    sent.seedTemplate('prof-1', 'visit_confirmed', 'Hi {{customer_name}}, your visit on {{visit_time}} is confirmed.');
    sent.seedTemplate('prof-1', 'appointment_reminder', GOOD);
    const list = await service.list('prof-1');
    assert.equal(sent.of('retrieveTemplate').length, 2);
    assert.ok(sent.of('retrieveTemplate').every((c) => c.profileId === 'prof-1'));
    assert.deepEqual(list.map((t) => t.body).sort(), [GOOD, 'Hi {{customer_name}}, your visit on {{visit_time}} is confirmed.'].sort());
    assert.deepEqual(list.find((t) => t.name === 'visit_confirmed')?.variables, ['customer_name', 'visit_time']);
  });

  test('at most 50 templates are retrieved one by one', async () => {
    const { sent, service } = setup();
    sent.listWithoutBodies = true;
    for (let i = 0; i < MAX_RETRIEVES + 5; i++) sent.seedTemplate('prof-1', `template_${i}`, 'Hello {{name}} and welcome to the shop today.');
    const list = await service.list('prof-1');
    assert.equal(list.length, MAX_RETRIEVES + 5);
    assert.equal(sent.of('retrieveTemplate').length, MAX_RETRIEVES);
    assert.equal(list.filter((t) => t.body === '').length, 5);
  });

  test('a retrieve that fails keeps the template with an empty body', async () => {
    const { sent, service } = setup();
    sent.listWithoutBodies = true;
    sent.seedTemplate('prof-1', 'visit_confirmed', 'Hi {{name}}, your visit is confirmed today.');
    sent.failNext('retrieveTemplate', sentError(500, 'INTERNAL_001', 'down'));
    const list = await service.list('prof-1');
    assert.equal(list.length, 1);
    assert.equal(list[0]?.body, '');
  });

  test('find returns a template by id and nothing for an unknown id or another profile', async () => {
    const { sent, service } = setup();
    const own = sent.seedTemplate('prof-1', 'visit_confirmed', 'Hi {{name}}, your visit is confirmed today.');
    const foreign = sent.seedTemplate('prof-2', 'other_tenant', 'Hi {{name}}, your visit is confirmed today.');
    assert.equal((await service.find('prof-1', own.id))?.name, 'visit_confirmed');
    assert.equal(await service.find('prof-1', 'missing'), undefined);
    assert.equal(await service.find('prof-1', foreign.id), undefined);
  });

  test('find does not offer a system template', async () => {
    const { sent, service } = setup();
    const system = sent.templatesOf('prof-1')[0];
    assert.equal(await service.find('prof-1', system?.id ?? ''), undefined);
  });

  test('forget drops the cache of one profile', async () => {
    const { sent, service } = setup();
    await service.list('prof-1');
    service.forget('prof-1');
    await service.list('prof-1');
    assert.equal(sent.of('listTemplates').length, 2);
  });

  test('sandbox mode makes no call and lists nothing', async () => {
    const { sent, service } = setup({ sandbox: true });
    assert.deepEqual(await service.list('prof-1'), []);
    assert.equal(sent.calls.length, 0);
  });

  test('sandbox mode refuses to create a template with a 409 and makes no call', async () => {
    const { sent, service } = setup({ sandbox: true });
    await assert.rejects(service.create('prof-1', { name: 'reminder_one', body: GOOD }), (err) => err instanceof ApiError && err.status === 409 && err.details.code === 'sandbox');
    assert.equal(sent.calls.length, 0);
  });

  test('create sends a UTILITY en_US definition for review under the profile, and answers PENDING', async () => {
    const { sent, service } = setup();
    const created = await service.create('prof-1', { name: 'appointment_reminder', body: GOOD });
    assert.deepEqual(created, {
      id: 'tpl-1',
      name: 'appointment_reminder',
      status: 'PENDING',
      body: GOOD,
      variables: ['customer_name', 'business_name', 'visit_time'],
      createdAt: new Date(START).toISOString(),
    });
    const [call] = sent.of('createTemplate');
    assert.equal(call?.profileId, 'prof-1');
    const input = call?.input as { name: string; definition: unknown };
    assert.equal(input.name, 'appointment_reminder');
    assert.deepEqual(input.definition, buildDefinition({ name: 'appointment_reminder', body: GOOD, variables: ['customer_name', 'business_name', 'visit_time'] }));
  });

  test('create answers the status Sent reports', async () => {
    const { sent, service } = setup();
    sent.newTemplateStatus = 'APPROVED';
    assert.equal((await service.create('prof-1', { name: 'appointment_reminder', body: GOOD })).status, 'APPROVED');
  });

  test('create clears the cache so the next list shows the new template', async () => {
    const { sent, service } = setup();
    assert.deepEqual(await service.list('prof-1'), []);
    await service.create('prof-1', { name: 'appointment_reminder', body: GOOD });
    const list = await service.list('prof-1');
    assert.deepEqual(list.map((t) => t.name), ['appointment_reminder']);
    assert.equal(list[0]?.status, 'PENDING');
    assert.equal(sent.of('listTemplates').length, 2);
  });

  test('create refuses an invalid draft before any Sent call', async () => {
    const { sent, service } = setup();
    await assert.rejects(service.create('prof-1', { name: 'reminder_one', body: 'Hi {{A}}' }), (err) => err instanceof ApiError && err.status === 400);
    await assert.rejects(service.create('prof-1', { name: 'Bad', body: GOOD }), (err) => err instanceof ApiError && err.status === 400);
    assert.equal(sent.calls.length, 0);
  });

  test('the idempotency key is the same for the same draft and differs for another body or profile', async () => {
    const { sent, service } = setup();
    await service.create('prof-1', { name: 'appointment_reminder', body: GOOD });
    await service.create('prof-1', { name: 'appointment_reminder', body: GOOD }).catch(() => undefined);
    await service.create('prof-1', { name: 'appointment_reminder', body: GOOD.replace('reminder', 'notice') }).catch(() => undefined);
    await service.create('prof-2', { name: 'appointment_reminder', body: GOOD });
    const keys = sent.of('createTemplate').map((c) => c.idempotencyKey as string);
    assert.equal(keys[0], keys[1]);
    assert.notEqual(keys[0], keys[2]);
    assert.notEqual(keys[0], keys[3]);
    for (const key of keys) assert.match(key, /^[A-Za-z0-9_-]{1,255}$/);
    assert.ok(keys[0]?.includes('prof-1'));
  });

  test('a retry of the same draft returns the template Sent already created', async () => {
    const { sent, service } = setup();
    const first = await service.create('prof-1', { name: 'appointment_reminder', body: GOOD });
    sent.templateLists.get('prof-1')?.pop();
    const second = await service.create('prof-1', { name: 'appointment_reminder', body: GOOD });
    assert.equal(second.id, first.id);
  });

  test('a Sent 400 with details becomes one readable message', async () => {
    const { sent, service } = setup();
    sent.failNext('createTemplate', sentError(400, 'VALIDATION_001', 'The request did not pass validation', { 'definition.body': ['Body must have either multiChannel OR both sms and whatsapp channels'], name: ['name is already used', 'name is too long'] }));
    await assert.rejects(service.create('prof-1', { name: 'appointment_reminder', body: GOOD }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 400);
      assert.equal(err.details.code, 'template_rejected');
      assert.equal(
        err.message,
        'Sent did not accept the template. The request did not pass validation. Body must have either multiChannel OR both sms and whatsapp channels. name is already used. name is too long.',
      );
      return true;
    });
  });

  test('a Sent 400 without details still gives a message, and a 422 is treated the same', async () => {
    const { sent, service } = setup();
    sent.failNext('createTemplate', sentError(400, 'VALIDATION_001', 'Name is required'));
    await assert.rejects(service.create('prof-1', { name: 'appointment_reminder', body: GOOD }), /Sent did not accept the template\. Name is required\./);
    sent.failNext('createTemplate', sentError(422, 'VALIDATION_003', 'Cannot be processed.'));
    await assert.rejects(service.create('prof-1', { name: 'appointment_reminder', body: GOOD }), (err) => err instanceof ApiError && err.status === 400 && /Cannot be processed\./.test(err.message));
  });

  test('a duplicate name at Sent is a 409 with a fix', async () => {
    const { sent, service } = setup();
    sent.seedTemplate('prof-1', 'appointment_reminder', GOOD);
    await assert.rejects(service.create('prof-1', { name: 'appointment_reminder', body: GOOD }), (err) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 409);
      assert.equal(err.details.code, 'template_conflict');
      assert.match(err.details.fix ?? '', /another name/);
      return true;
    });
  });

  test('other Sent failures on create are explained like any Sent error', async () => {
    const { sent, service } = setup();
    sent.failNext('createTemplate', connectionError());
    await assert.rejects(service.create('prof-1', { name: 'appointment_reminder', body: GOOD }), (err) => err instanceof ApiError && err.status === 503);
    sent.failNext('createTemplate', sentError(500, 'INTERNAL_001', 'Something broke'));
    await assert.rejects(service.create('prof-1', { name: 'appointment_reminder', body: GOOD }), (err) => err instanceof ApiError && err.status === 502 && err.details.code === 'INTERNAL_001');
  });

  test('a failed create leaves the cache alone', async () => {
    const { sent, service } = setup();
    await service.list('prof-1');
    sent.failNext('createTemplate', sentError(500, 'INTERNAL_001', 'down'));
    await service.create('prof-1', { name: 'appointment_reminder', body: GOOD }).catch(() => undefined);
    await service.list('prof-1');
    assert.equal(sent.of('listTemplates').length, 1);
  });
});

describe('shared files and demo templates', () => {
  test('the draft rules file has no imports, so the browser bundle stays small', () => {
    const source = readFileSync(new URL('../lib/client/template-draft.ts', import.meta.url), 'utf8');
    assert.ok(!/^import /m.test(source));
  });

  test('both demo templates pass the same rules a tenant has to pass', () => {
    for (const template of DEMO_TEMPLATES) {
      assert.equal(templateNameProblem(template.name), null, template.name);
      assert.deepEqual(analyzeBody(template.body).problems, [], template.name);
      assert.deepEqual(analyzeBody(template.body).variables, ['customer_name', 'business_name', 'visit_time']);
    }
  });

  test('the demo messages read like texts and carry no unfilled variable', () => {
    for (const tenant of DEMO_TENANTS) for (const text of tenant.templates) assert.ok(!text.includes('{{'), text);
  });
});
