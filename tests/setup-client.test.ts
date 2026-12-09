import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { SETUP_PATH, setupBannerText, setupBannerTone, setupProgress, usNumberOption } from '../lib/client/setup';
import type { PlatformSetup, PlatformSetupId, PlatformSetupItem } from '../lib/client/types';

const IDS: PlatformSetupId[] = ['key', 'brand', 'campaign', 'us_number', 'webhook', 'webhook_secret', 'sandbox'];

function setup(states: Partial<Record<PlatformSetupId, PlatformSetupItem['state']>> = {}, over: Partial<PlatformSetup> = {}): PlatformSetup {
  const items = IDS.map((id) => ({ id, title: id, state: states[id] ?? 'done', detail: 'detail' }));
  const state = (id: PlatformSetupId) => items.find((i) => i.id === id)?.state;
  return {
    checkedAt: '2026-03-10T12:00:00.000Z',
    organizationName: 'Northwind Messaging',
    sandbox: false,
    webhookAddress: 'https://app.example.com/webhooks/sent',
    canCreateTenants: !['key', 'brand', 'webhook', 'webhook_secret'].some((id) => state(id as PlatformSetupId) === 'blocked'),
    canRegisterUsNumbers: state('brand') === 'done' && state('campaign') === 'done',
    items,
    unread: [],
    commands: [],
    ...over,
  };
}

describe('the banner', () => {
  test('counts the done items', () => {
    assert.deepEqual(setupProgress(setup()), { done: 7, total: 7, blocksTenants: false });
    assert.deepEqual(setupProgress(setup({ campaign: 'blocked', us_number: 'pending' })), { done: 5, total: 7, blocksTenants: false });
  });

  test('says N of M done', () => {
    assert.equal(setupBannerText(setup()), 'Platform setup: 7 of 7 done');
    assert.equal(setupBannerText(setup({ webhook: 'blocked', webhook_secret: 'blocked' })), 'Platform setup: 5 of 7 done');
  });

  test('counts only the sandbox item in sandbox mode', () => {
    const sandbox = setup({}, { items: [{ id: 'sandbox', title: 'Live mode', state: 'pending', detail: 'Nothing is delivered in sandbox mode.' }] });
    assert.equal(setupBannerText(sandbox), 'Platform setup: 0 of 1 done');
  });

  test('is red when something blocks creating tenants', () => {
    assert.equal(setupBannerTone(setup({ webhook: 'blocked' })), 'bad');
    assert.equal(setupBannerTone(setup({ brand: 'blocked' })), 'bad');
    assert.equal(setupProgress(setup({ brand: 'blocked' })).blocksTenants, true);
  });

  test('is green otherwise, even with a blocked campaign', () => {
    assert.equal(setupBannerTone(setup()), 'good');
    assert.equal(setupBannerTone(setup({ campaign: 'blocked' })), 'good');
  });

  test('links to the setup page', () => {
    assert.equal(SETUP_PATH, '/operator/setup');
  });
});

describe('the US number option', () => {
  test('is on while the setup is not loaded or could not be read', () => {
    assert.deepEqual(usNumberOption(null), { enabled: true, reason: null });
  });

  test('is on when brand and campaign are done', () => {
    assert.deepEqual(usNumberOption(setup()), { enabled: true, reason: null });
  });

  test('is off without a campaign and says why', () => {
    const option = usNumberOption(setup({ campaign: 'blocked' }));
    assert.equal(option.enabled, false);
    assert.match(option.reason ?? '', /no registered campaign/);
  });

  test('is off while the campaign is in review', () => {
    const option = usNumberOption(setup({ campaign: 'pending' }));
    assert.equal(option.enabled, false);
    assert.match(option.reason ?? '', /still in review/);
  });

  test('is off without a brand', () => {
    const option = usNumberOption(setup({ brand: 'blocked' }));
    assert.equal(option.enabled, false);
    assert.match(option.reason ?? '', /no registered brand/);
  });

  test('names both when both are missing', () => {
    const option = usNumberOption(setup({ brand: 'blocked', campaign: 'blocked' }));
    assert.match(option.reason ?? '', /brand and the organization has no registered campaign/);
  });

  test('stays on when the item that decides it could not be read', () => {
    const unread = setup({ brand: 'pending', campaign: 'pending' }, { unread: ['brand', 'campaign'] });
    assert.deepEqual(usNumberOption(unread), { enabled: true, reason: null });
  });

  test('is off for a known blocked campaign even when the brand could not be read', () => {
    const option = usNumberOption(setup({ brand: 'pending', campaign: 'blocked' }, { unread: ['brand'] }));
    assert.equal(option.enabled, false);
    assert.doesNotMatch(option.reason ?? '', /brand/);
  });

  test('is on in sandbox mode', () => {
    assert.equal(usNumberOption(setup({}, { sandbox: true, canRegisterUsNumbers: true })).enabled, true);
  });
});
