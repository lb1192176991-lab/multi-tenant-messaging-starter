import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  buildCreateRequest,
  CHOOSE_PROFILE,
  type CreateChoices,
  deleteLabel,
  deleteWarning,
  describeProfileStatus,
  originDetail,
  originLabel,
  PROFILE_MODES,
  profileOptionLabel,
  suggestedFields,
  validateProfileChoice,
} from '../lib/client/profile-link';
import type { UnlinkedProfile } from '../lib/client/types';

const profile = (over: Partial<UnlinkedProfile> = {}): UnlinkedProfile => ({ id: 'prof-1', name: 'Cedar Hill Bakery', shortName: 'CedarHill', status: 'ACTIVE', usSender: 'ACTIVE', ...over });

const choices = (over: Partial<CreateChoices> = {}): CreateChoices => ({
  mode: 'create',
  fields: { name: '  Cedar Hill Bakery ', shortName: ' CedarHill ', ownerEmail: ' owner@cedarhill.example ' },
  inheritCompliance: true,
  billing: 'organization',
  usNumber: false,
  existingProfileId: '',
  ...over,
});

describe('the two ways to give a tenant a profile', () => {
  test('the create choice comes first, so it is the default order of the form', () => {
    assert.deepEqual(PROFILE_MODES.map((m) => m.mode), ['create', 'link']);
  });

  test('the titles are the ones the form shows', () => {
    assert.deepEqual(PROFILE_MODES.map((m) => m.title), ['Create a new Sent profile', 'Link an existing Sent profile']);
  });

  test('the link choice says the profile keeps its own settings', () => {
    assert.match(PROFILE_MODES[1]?.detail ?? '', /keeps its own registration, billing and sender/);
  });
});

describe('buildCreateRequest', () => {
  test('a new profile carries the three options and the trimmed fields', () => {
    assert.deepEqual(buildCreateRequest(choices({ usNumber: true, billing: 'profile', inheritCompliance: true })), {
      name: 'Cedar Hill Bakery',
      shortName: 'CedarHill',
      ownerEmail: 'owner@cedarhill.example',
      inheritCompliance: true,
      usNumber: true,
      billing: 'profile',
    });
  });

  test('a new profile never carries existingProfileId', () => {
    assert.ok(!('existingProfileId' in buildCreateRequest(choices({ existingProfileId: 'prof-1' }))));
  });

  test('a linked profile carries the id and none of the three options', () => {
    const body = buildCreateRequest(choices({ mode: 'link', existingProfileId: ' prof-1 ', usNumber: true, billing: 'profile', inheritCompliance: false }));
    assert.deepEqual(body, { name: 'Cedar Hill Bakery', shortName: 'CedarHill', ownerEmail: 'owner@cedarhill.example', existingProfileId: 'prof-1' });
    for (const key of ['inheritCompliance', 'billing', 'usNumber']) assert.ok(!(key in body), key);
  });
});

describe('validateProfileChoice', () => {
  test('an empty choice asks for a profile', () => {
    assert.equal(validateProfileChoice(''), CHOOSE_PROFILE);
    assert.equal(validateProfileChoice('   '), CHOOSE_PROFILE);
  });

  test('a chosen id passes', () => {
    assert.equal(validateProfileChoice('prof-1'), null);
  });
});

describe('describeProfileStatus and profileOptionLabel', () => {
  test('known statuses read as plain words', () => {
    assert.equal(describeProfileStatus('ACTIVE'), 'sender active');
    assert.equal(describeProfileStatus('NO_SENDER'), 'no sender');
    assert.equal(describeProfileStatus('PENDING_REVIEW'), 'sender in review');
  });

  test('an unknown status is shown in lower case words', () => {
    assert.equal(describeProfileStatus('SOMETHING_NEW'), 'something new');
  });

  test('the option shows the name, the sender name and the state', () => {
    assert.equal(profileOptionLabel(profile()), 'Cedar Hill Bakery (CedarHill), sender active');
  });

  test('the sender name is left out when it is the name or missing', () => {
    assert.equal(profileOptionLabel(profile({ shortName: 'Cedar Hill Bakery' })), 'Cedar Hill Bakery, sender active');
    assert.equal(profileOptionLabel(profile({ shortName: null, status: 'NO_SENDER' })), 'Cedar Hill Bakery, no sender');
  });

  test('a profile without a name is shown by its id', () => {
    assert.equal(profileOptionLabel(profile({ name: '  ', shortName: null })), 'prof-1, sender active');
  });
});

describe('suggestedFields', () => {
  const empty = { name: '', shortName: '', ownerEmail: 'owner@cedarhill.example' };

  test('fills an empty name and sender name from the profile and keeps the email', () => {
    assert.deepEqual(suggestedFields(profile(), empty), { name: 'Cedar Hill Bakery', shortName: 'CedarHill', ownerEmail: 'owner@cedarhill.example' });
  });

  test('keeps what the operator already typed', () => {
    const typed = { name: 'Typed Name', shortName: 'Typed', ownerEmail: '' };
    assert.deepEqual(suggestedFields(profile(), typed), typed);
  });

  test('a sender name that the form would refuse is not offered', () => {
    assert.equal(suggestedFields(profile({ shortName: 'Cedar-Hill!' }), empty).shortName, '');
    assert.equal(suggestedFields(profile({ shortName: '12345' }), empty).shortName, '');
    assert.equal(suggestedFields(profile({ shortName: 'TwelveLetters' }), empty).shortName, '');
    assert.equal(suggestedFields(profile({ shortName: null }), empty).shortName, '');
  });

  test('a long profile name is cut to the 40 characters the form allows', () => {
    assert.equal(suggestedFields(profile({ name: 'x'.repeat(60) }), empty).name.length, 40);
  });
});

describe('the wording for a linked and a created profile', () => {
  test('labels', () => {
    assert.equal(originLabel('linked'), 'Linked profile');
    assert.equal(originLabel('created'), 'Created profile');
  });

  test('the detail of a linked profile says it is managed on Sent', () => {
    assert.match(originDetail('linked'), /managed there/);
    assert.match(originDetail('created'), /platform created/);
  });

  test('the delete warning for a linked profile says it stays on Sent and is not deleted', () => {
    const text = deleteWarning('linked', 'Cedar Hill Bakery');
    assert.match(text, /stays on Sent/);
    assert.match(text, /not deleted/);
    assert.ok(!/deletes the Sent profile/i.test(text));
    assert.match(text, /users, contacts and messages/);
  });

  test('the delete warning for a created profile says the profile is deleted first', () => {
    const text = deleteWarning('created', 'Maple Street Dental');
    assert.match(text, /deletes the Sent profile first/);
    assert.ok(!/stays on Sent/.test(text));
  });

  test('the delete button says unlink for a linked profile', () => {
    assert.equal(deleteLabel('linked'), 'Unlink and delete tenant');
    assert.equal(deleteLabel('created'), 'Delete tenant');
  });
});
