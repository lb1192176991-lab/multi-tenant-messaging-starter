import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createLimiter } from '../src/limits';

const clock = (start = 1_000_000) => {
  let now = start;
  return { now: () => now, advance: (ms: number) => {
      now += ms;
    } };
};

describe('createLimiter', () => {
  test('allows the limit and refuses the next hit', () => {
    const c = clock();
    const limiter = createLimiter(3, 1000, c.now);
    assert.deepEqual([1, 2, 3, 4, 5].map(() => limiter.hit('a')), [true, true, true, false, false]);
  });

  test('keys are independent', () => {
    const limiter = createLimiter(1, 1000, clock().now);
    assert.equal(limiter.hit('a'), true);
    assert.equal(limiter.hit('b'), true);
    assert.equal(limiter.hit('a'), false);
    assert.equal(limiter.hit('b'), false);
  });

  test('the window is fixed from the first hit', () => {
    const c = clock();
    const limiter = createLimiter(2, 1000, c.now);
    limiter.hit('a');
    c.advance(900);
    limiter.hit('a');
    assert.equal(limiter.hit('a'), false);
    c.advance(99);
    assert.equal(limiter.hit('a'), false);
    c.advance(1);
    assert.equal(limiter.hit('a'), true);
  });

  test('a new window starts with a fresh count', () => {
    const c = clock();
    const limiter = createLimiter(2, 1000, c.now);
    limiter.hit('a');
    limiter.hit('a');
    assert.equal(limiter.hit('a'), false);
    c.advance(1000);
    assert.deepEqual([limiter.hit('a'), limiter.hit('a'), limiter.hit('a')], [true, true, false]);
  });

  test('blocked is true once the limit is reached and does not count', () => {
    const c = clock();
    const limiter = createLimiter(2, 1000, c.now);
    assert.equal(limiter.blocked('a'), false);
    limiter.hit('a');
    assert.equal(limiter.blocked('a'), false);
    limiter.hit('a');
    assert.equal(limiter.blocked('a'), true);
    assert.equal(limiter.blocked('a'), true);
    for (let i = 0; i < 50; i++) limiter.blocked('a');
    c.advance(1000);
    assert.equal(limiter.blocked('a'), false);
    assert.equal(limiter.hit('a'), true);
  });

  test('blocked on an unknown key is false and creates nothing', () => {
    const limiter = createLimiter(1, 1000, clock().now);
    assert.equal(limiter.blocked('nobody'), false);
    assert.equal(limiter.size(), 0);
  });

  test('five failures in five minutes block the sixth attempt', () => {
    const c = clock();
    const limiter = createLimiter(5, 5 * 60_000, c.now);
    for (let i = 0; i < 5; i++) {
      assert.equal(limiter.blocked('ip'), false);
      limiter.hit('ip');
    }
    assert.equal(limiter.blocked('ip'), true);
    c.advance(5 * 60_000);
    assert.equal(limiter.blocked('ip'), false);
  });

  test('reset clears a key', () => {
    const limiter = createLimiter(1, 1000, clock().now);
    limiter.hit('a');
    assert.equal(limiter.blocked('a'), true);
    limiter.reset('a');
    assert.equal(limiter.blocked('a'), false);
    assert.equal(limiter.hit('a'), true);
    limiter.reset('unknown');
  });

  test('a limit of zero refuses everything', () => {
    const limiter = createLimiter(0, 1000, clock().now);
    assert.equal(limiter.blocked('a'), true);
    assert.equal(limiter.hit('a'), false);
  });

  test('a short sweep leaves later expired keys for later calls', () => {
    const c = clock();
    const limiter = createLimiter(1, 1000, c.now);
    for (let i = 0; i < 100; i++) limiter.hit(`key-${i}`);
    c.advance(1000);
    limiter.hit('fresh');
    assert.equal(limiter.size(), 100 - 8 + 1);
  });

  test('expired keys are removed by later hits so memory stays bounded', () => {
    const c = clock();
    const limiter = createLimiter(1, 1000, c.now);
    for (let i = 0; i < 1000; i++) limiter.hit(`key-${i}`);
    assert.equal(limiter.size(), 1000);
    c.advance(1000);
    // Each call sweeps a bounded number of entries, so a burst of new keys drains the old ones.
    for (let i = 0; i < 200; i++) limiter.hit(`fresh-${i}`);
    assert.equal(limiter.size(), 200);
  });

  test('a stream of unique keys never holds more than one window of them', () => {
    const c = clock();
    const limiter = createLimiter(5, 1000, c.now);
    let peak = 0;
    for (let i = 0; i < 20_000; i++) {
      limiter.hit(`ip-${i}`);
      c.advance(10);
      peak = Math.max(peak, limiter.size());
    }
    // 100 keys arrive per 1000 ms window, plus the few entries a sweep leaves behind.
    assert.ok(peak <= 120, `peak ${peak}`);
  });

  test('a returning key moves behind newer keys so sweeping stays in expiry order', () => {
    const c = clock();
    const limiter = createLimiter(1, 1000, c.now);
    limiter.hit('a');
    c.advance(500);
    limiter.hit('b');
    c.advance(600);
    limiter.hit('a');
    assert.equal(limiter.size(), 1 + 1);
    c.advance(1000);
    for (let i = 0; i < 3; i++) limiter.hit('z');
    assert.equal(limiter.size(), 1);
  });

  test('undo takes back one counted attempt and never goes below zero', () => {
    const limiter = createLimiter(2, 1000, clock().now);
    limiter.hit('a');
    limiter.hit('a');
    assert.equal(limiter.blocked('a'), true);
    limiter.undo('a');
    assert.equal(limiter.blocked('a'), false);
    limiter.undo('a');
    limiter.undo('a');
    limiter.undo('missing');
    assert.equal(limiter.hit('a'), true);
    assert.equal(limiter.hit('a'), true);
    assert.equal(limiter.hit('a'), false);
  });
});
