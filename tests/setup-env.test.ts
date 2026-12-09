import assert from 'node:assert/strict';
import { chmodSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { setEnvValue } from '../scripts/env-file';

const mode = (file: string) => statSync(file).mode & 0o777;
const fresh = () => join(mkdtempSync(join(tmpdir(), 'env-')), '.env');

describe('setEnvValue', () => {
  test('creates the file with owner-only permissions', () => {
    const file = fresh();
    setEnvValue(file, 'SENT_DM_WEBHOOK_SECRET', 'whsec_one');
    assert.equal(readFileSync(file, 'utf8'), 'SENT_DM_WEBHOOK_SECRET=whsec_one\n');
    assert.equal(mode(file), 0o600);
  });

  test('tightens the permissions of an existing file', () => {
    const file = fresh();
    writeFileSync(file, 'A=1\n');
    chmodSync(file, 0o644);
    setEnvValue(file, 'B', '2');
    assert.equal(mode(file), 0o600);
  });

  test('replaces an existing value and keeps the other lines', () => {
    const file = fresh();
    writeFileSync(file, 'A=1\nSENT_DM_WEBHOOK_SECRET=old\nB=2');
    setEnvValue(file, 'SENT_DM_WEBHOOK_SECRET', 'whsec_new');
    setEnvValue(file, 'C', '3');
    assert.equal(readFileSync(file, 'utf8'), 'A=1\nSENT_DM_WEBHOOK_SECRET=whsec_new\nB=2\nC=3\n');
  });

  test('values with replacement characters are written as they are', () => {
    const file = fresh();
    writeFileSync(file, 'SECRET=old\n');
    setEnvValue(file, 'SECRET', 'a$&b$1$$c');
    assert.equal(readFileSync(file, 'utf8'), 'SECRET=a$&b$1$$c\n');
  });

  test('a value with a line break is rejected so it cannot add a variable', () => {
    const file = fresh();
    assert.throws(() => setEnvValue(file, 'SECRET', 'a\nEVIL=1'), /line break/);
  });

  test('a key that is not an environment variable name is rejected', () => {
    const file = fresh();
    assert.throws(() => setEnvValue(file, 'A.*', 'x'), /Invalid environment variable name/);
  });
});
