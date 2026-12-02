import assert from 'node:assert/strict';
import { test } from 'vitest';
import { CredentialCipher, hasPermission, tokenHash } from '../packages/security/src/index.ts';

test('authenticates encrypted credentials against the account identity', () => {
  const cipher = new CredentialCipher(2, Buffer.alloc(32, 5), { 1: Buffer.alloc(32, 4) });
  const sealed = cipher.seal('secret-example', 'account-one');
  assert.equal(sealed.keyVersion, 2);
  assert.equal(cipher.open(sealed, 'account-one'), 'secret-example');
  assert.throws(() => cipher.open(sealed, 'another-account'));
  assert.notEqual(sealed.ciphertext, 'secret-example');
});

test('workspace roles and token scopes both restrict mutations', () => {
  assert.equal(hasPermission('VIEWER', 'deployments:write'), false);
  assert.equal(hasPermission('DEVELOPER', 'deployments:write'), true);
  assert.equal(hasPermission('ADMIN', 'deployments:write', ['deployments:read']), false);
  assert.equal(tokenHash('token').length, 64);
});
