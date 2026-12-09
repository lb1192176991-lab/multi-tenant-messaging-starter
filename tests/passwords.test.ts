import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { PASSWORD_ALPHABET, generatePassword, hashPassword, verifyAgainstDummy, verifyPassword } from '../src/passwords';

describe('passwords', () => {
  test('a hash has the documented format', async () => {
    const hash = await hashPassword('correct horse');
    const parts = hash.split('$');
    assert.deepEqual(parts.slice(0, 4), ['scrypt', '16384', '8', '1']);
    assert.equal(parts.length, 6);
    assert.equal(Buffer.from(parts[4] as string, 'base64url').length, 16);
    assert.equal(parts[4], Buffer.from(parts[4] as string, 'base64url').toString('base64url'));
    assert.equal(parts[5], Buffer.from(parts[5] as string, 'base64url').toString('base64url'));
  });

  test('the right password verifies and a wrong one does not', async () => {
    const hash = await hashPassword('correct horse');
    assert.equal(await verifyPassword('correct horse', hash), true);
    assert.equal(await verifyPassword('correct horsf', hash), false);
    assert.equal(await verifyPassword('', hash), false);
  });

  test('the same password gets a different salt each time', async () => {
    const [one, two] = await Promise.all([hashPassword('same'), hashPassword('same')]);
    assert.notEqual(one, two);
    assert.equal(await verifyPassword('same', one), true);
    assert.equal(await verifyPassword('same', two), true);
  });

  test('a tampered hash or salt fails', async () => {
    const parts = (await hashPassword('secret-1')).split('$');
    const flip = (value: string) => `${value.startsWith('A') ? 'B' : 'A'}${value.slice(1)}`;
    assert.equal(await verifyPassword('secret-1', [...parts.slice(0, 5), flip(parts[5] as string)].join('$')), false);
    assert.equal(await verifyPassword('secret-1', [...parts.slice(0, 4), flip(parts[4] as string), parts[5]].join('$')), false);
  });

  test('a truncated hash fails', async () => {
    const hash = await hashPassword('secret-1');
    assert.equal(await verifyPassword('secret-1', hash.slice(0, -4)), false);
  });

  test('changed cost parameters fail', async () => {
    const parts = (await hashPassword('secret-1')).split('$');
    assert.equal(await verifyPassword('secret-1', ['scrypt', '8192', ...parts.slice(2)].join('$')), false);
    assert.equal(await verifyPassword('secret-1', [parts[0], parts[1], '4', ...parts.slice(3)].join('$')), false);
  });

  test('malformed stored values read as a mismatch and never throw', async () => {
    const malformed = [
      '',
      'not a hash',
      'scrypt',
      'scrypt$16384$8$1$salt',
      'scrypt$x$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$16383$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$0$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$4294967296$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$16384$0$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$16384$8$0$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$16384$8$1$$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$16384$8$1$c2FsdHNhbHRzYWx0$',
      'scrypt$16384$8$1$c2FsdHNhbHRzYWx0$aA',
      'bcrypt$16384$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA',
      'scrypt$16384$8$1$c2FsdHNhbHRzYWx0$aGFzaGhhc2hoYXNoaGFzaA$extra',
    ];
    for (const stored of malformed) assert.equal(await verifyPassword('anything', stored), false, stored);
  });

  test('a long password and unicode round trip', async () => {
    const long = 'p'.repeat(2000);
    assert.equal(await verifyPassword(long, await hashPassword(long)), true);
    const accented = 'Pässwörd-é-9';
    assert.equal(await verifyPassword(accented, await hashPassword(accented)), true);
  });

  test('verifyAgainstDummy resolves without a result and is repeatable', async () => {
    assert.equal(await verifyAgainstDummy('anything'), undefined);
    assert.equal(await verifyAgainstDummy('anything else'), undefined);
  });

  describe('generatePassword', () => {
    test('is 16 characters from the unambiguous alphabet', () => {
      for (let i = 0; i < 200; i++) {
        const password = generatePassword();
        assert.equal(password.length, 16);
        for (const char of password) assert.ok(PASSWORD_ALPHABET.includes(char), char);
      }
    });

    test('leaves out lookalike characters', () => {
      for (const char of '0O1lI') assert.equal(PASSWORD_ALPHABET.includes(char), false, char);
    });

    test('does not repeat across calls', () => {
      assert.equal(new Set(Array.from({ length: 100 }, generatePassword)).size, 100);
    });

    test('a generated password hashes and verifies', async () => {
      const password = generatePassword();
      assert.equal(await verifyPassword(password, await hashPassword(password)), true);
    });
  });
});
