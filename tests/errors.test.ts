import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import SentDm from '@sentdm/sentdm';
import { ApiError, explainReasonCode, explainSentError, SENDER_FAILURE_CODES, sentRejection } from '../src/errors';
import { connectionError, sentError } from './helpers';

describe('explainSentError', () => {
  test('returns undefined for errors that are not from Sent', () => {
    assert.equal(explainSentError(new Error('boom')), undefined);
    assert.equal(explainSentError('text'), undefined);
    assert.equal(explainSentError(undefined), undefined);
  });

  test('explains a rejected organization key', () => {
    for (const status of [401, 403]) {
      const explained = explainSentError(sentError(status, 'AUTH_001', 'Invalid key'));
      assert.equal(explained?.status, 502);
      assert.match(explained?.message ?? '', /Check SENT_DM_API_KEY/);
    }
  });

  test('translates AUTH_005 into the onboarding message with a fix', () => {
    const explained = explainSentError(sentError(403, 'AUTH_005', 'Organization not onboarded'));
    assert.equal(explained?.code, 'AUTH_005');
    assert.match(explained?.message ?? '', /onboarded/);
    assert.match(explained?.fix ?? '', /KYC and add a payment method/);
  });

  test('explains a missing resource', () => {
    const explained = explainSentError(sentError(404, 'RESOURCE_001', 'Not found'));
    assert.equal(explained?.status, 502);
    assert.match(explained?.message ?? '', /could not find/);
  });

  test('explains rate limiting with status 429', () => {
    const explained = explainSentError(sentError(429, 'RATE_001', 'Slow down'));
    assert.equal(explained?.status, 429);
    assert.match(explained?.message ?? '', /rate limiting/);
  });

  test('includes the message and first detail of a rejected request', () => {
    const explained = explainSentError(sentError(400, 'VALIDATION_001', 'Invalid body', { short_name: ['must be 3 to 11 characters'] }));
    assert.equal(explained?.status, 400);
    assert.equal(explained?.message, 'Sent rejected the request: Invalid body: must be 3 to 11 characters');
  });

  test('treats 422 like a rejected request', () => {
    assert.equal(explainSentError(sentError(422, 'VALIDATION_002', 'Unprocessable'))?.status, 400);
  });

  test('explains a connection failure with status 503 and no code', () => {
    const explained = explainSentError(connectionError());
    assert.equal(explained?.status, 503);
    assert.equal(explained?.code, undefined);
    assert.match(explained?.message ?? '', /Could not reach Sent/);
  });

  test('keeps the code and the request id for other failures', () => {
    const explained = explainSentError(sentError(500, 'INTERNAL_001', 'Something broke'));
    assert.equal(explained?.status, 502);
    assert.equal(explained?.code, 'INTERNAL_001');
    assert.equal(explained?.requestId, 'req_test_1');
    assert.equal(explained?.message, 'Sent returned an error: Something broke');
  });

  test('falls back to the status when the body has no message', () => {
    const err = SentDm.APIError.generate(500, undefined, undefined, new Headers());
    assert.equal(explainSentError(err)?.message, 'Sent returned an error (500)');
  });

  test('adds the fix of a known reason code to any error', () => {
    const explained = explainSentError(sentError(400, 'DELIVERY_003', 'No sender'));
    assert.match(explained?.fix ?? '', /US sender/);
  });

  test('never contains the API key', () => {
    const explained = explainSentError(sentError(401, 'AUTH_001', 'Invalid key'));
    assert.ok(!JSON.stringify(explained).includes('test-org-key'));
  });
});

describe('explainReasonCode', () => {
  const known: [string, RegExp][] = [
    ['DELIVERY_003', /US number needs a US sender on the tenant's profile/],
    ['DELIVERY_007', /not registered on this channel/],
    ['BUSINESS_003', /opted out/],
    ['BUSINESS_004', /opted out/],
    ['BUSINESS_029', /not an active sender/],
    ['AUTH_005', /not onboarded.*KYC.*payment method/],
    ['CHANNEL_007', /WhatsApp.*phone number/],
    ['CONVERSATION_TEMPLATE_REQUIRED', /Free text only works after the contact has replied.*approved template/],
    ['BUSINESS_005', /not approved yet.*Templates page/],
  ];
  for (const [code, pattern] of known) {
    test(`${code} has a plain fix sentence`, () => {
      assert.match(explainReasonCode(code) ?? '', pattern);
    });
  }

  test('unknown, empty and missing codes return null', () => {
    assert.equal(explainReasonCode('NOPE_999'), null);
    assert.equal(explainReasonCode(''), null);
    assert.equal(explainReasonCode(null), null);
    assert.equal(explainReasonCode(undefined), null);
  });

  test('the sender failure codes all have a fix', () => {
    for (const code of SENDER_FAILURE_CODES) assert.ok(explainReasonCode(code));
  });
});

describe('the template reason codes', () => {
  test('CONVERSATION_TEMPLATE_REQUIRED tells the tenant to send an approved template', () => {
    const fix = explainReasonCode('CONVERSATION_TEMPLATE_REQUIRED') ?? '';
    assert.match(fix, /Send with an approved template instead/);
    assert.match(fix, /reply from the contact opens a conversation/);
  });

  test('BUSINESS_005 says to wait for the review or fix and resubmit', () => {
    const fix = explainReasonCode('BUSINESS_005') ?? '';
    assert.match(fix, /Wait for the review to finish/);
    assert.match(fix, /fix the template and submit it again/);
    assert.match(fix, /send only approved templates/);
  });

  test('neither code means the tenant has no working sender', () => {
    assert.ok(!SENDER_FAILURE_CODES.includes('CONVERSATION_TEMPLATE_REQUIRED'));
    assert.ok(!SENDER_FAILURE_CODES.includes('BUSINESS_005'));
  });

  test('a lookalike code stays unknown', () => {
    assert.equal(explainReasonCode('BUSINESS_006'), null);
    assert.equal(explainReasonCode('conversation_template_required'), null);
  });

  test('explainSentError adds the fix of a template code', () => {
    assert.match(explainSentError(sentError(400, 'BUSINESS_005', 'Template not approved'))?.fix ?? '', /not approved yet/);
  });

  test('no fix sentence contains a dash used as punctuation', () => {
    for (const code of ['CONVERSATION_TEMPLATE_REQUIRED', 'BUSINESS_005']) assert.ok(!/[\u2013\u2014]/.test(explainReasonCode(code) ?? ''));
  });
});

describe('sentRejection', () => {
  test('is null for errors that are not a 400 or 422', () => {
    assert.equal(sentRejection(new Error('boom')), null);
    assert.equal(sentRejection(sentError(404, 'RESOURCE_001', 'Not found')), null);
    assert.equal(sentRejection(sentError(500, 'INTERNAL_001', 'down')), null);
    assert.equal(sentRejection(connectionError()), null);
    assert.equal(sentRejection(undefined), null);
  });

  test('joins the message and every detail into sentences', () => {
    const err = sentError(400, 'VALIDATION_001', 'Validation failed', { name: ['is too long', 'must be lowercase'], body: ['Body must have either multiChannel OR both sms and whatsapp channels.'] });
    assert.equal(sentRejection(err), 'Validation failed. is too long. must be lowercase. Body must have either multiChannel OR both sms and whatsapp channels.');
  });

  test('repeats nothing and ends each part with a period', () => {
    const err = sentError(400, 'VALIDATION_001', 'Name is required', { name: ['Name is required'] });
    assert.equal(sentRejection(err), 'Name is required.');
  });

  test('a message alone is enough, and a 422 counts', () => {
    assert.equal(sentRejection(sentError(400, 'VALIDATION_001', 'Name is required')), 'Name is required.');
    assert.equal(sentRejection(sentError(422, 'VALIDATION_003', 'Cannot process')), 'Cannot process.');
  });

  test('is null when Sent gave no text at all', () => {
    const err = SentDm.APIError.generate(400, {}, undefined, new Headers());
    assert.equal(sentRejection(err), null);
  });
});

describe('ApiError', () => {
  test('builds the body from the message, code, fix and extras', () => {
    const err = new ApiError(409, 'Taken', { code: 'name_taken', fix: 'Pick another', extra: { tenant: { id: 't1' } } });
    assert.deepEqual(err.body(), { error: 'Taken', code: 'name_taken', fix: 'Pick another', tenant: { id: 't1' } });
    assert.equal(err.status, 409);
  });

  test('omits what is not set', () => {
    assert.deepEqual(new ApiError(400, 'Bad').body(), { error: 'Bad' });
  });
});

describe('an organization with nothing to inherit', () => {
  const FIX = 'The organization has no registered brand or campaign to inherit. Open Platform setup for the exact steps.';

  test('the brand refusal gets the plain fix', () => {
    const explained = explainSentError(sentError(400, 'VALIDATION_001', 'Your organization has no brand to inherit'));
    assert.equal(explained?.fix, FIX);
    assert.equal(explained?.status, 400);
    assert.equal(explained?.code, 'VALIDATION_001');
  });

  test('the campaign variant gets the same fix', () => {
    assert.equal(explainSentError(sentError(400, 'VALIDATION_001', 'Your organization has no campaign to inherit'))?.fix, FIX);
  });

  test('the wording is matched without regard to case', () => {
    assert.equal(explainSentError(sentError(400, 'VALIDATION_001', 'Organization has NO BRAND TO INHERIT.'))?.fix, FIX);
  });

  test('a detail that carries the wording counts too', () => {
    const explained = explainSentError(sentError(400, 'VALIDATION_001', 'Invalid body', { compliance: ['The organization has no campaign to inherit'] }));
    assert.equal(explained?.fix, FIX);
  });

  test('a 422 with the wording gets the fix', () => {
    assert.equal(explainSentError(sentError(422, 'VALIDATION_001', 'no brand to inherit'))?.fix, FIX);
  });

  test('the original reason stays in the message', () => {
    const explained = explainSentError(sentError(400, 'VALIDATION_001', 'Your organization has no brand to inherit'));
    assert.match(explained?.message ?? '', /no brand to inherit/);
  });

  test('another 400 keeps no fix', () => {
    const explained = explainSentError(sentError(400, 'VALIDATION_001', 'Invalid body', { short_name: ['must be 3 to 11 characters'] }));
    assert.equal(explained?.fix, undefined);
    assert.equal(explained?.message, 'Sent rejected the request: Invalid body: must be 3 to 11 characters');
  });

  test('the wording on a non 400 error is not mapped', () => {
    assert.equal(explainSentError(sentError(500, 'INTERNAL_001', 'no brand to inherit'))?.fix, undefined);
  });

  test('a known code keeps its own fix', () => {
    assert.match(explainSentError(sentError(400, 'DELIVERY_003', 'No sender'))?.fix ?? '', /POST \/v3\/channels\/sms/);
  });
});
