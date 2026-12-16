import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSession,
  verifySession,
  isAdminUsername,
  authorizeURL,
} from '../src/server/admin-auth.js';

const env = {
  NODELOC_CLIENT_ID: 'cid',
  NODELOC_CLIENT_SECRET: 'secret-for-test',
  NODELOC_ADMIN_USERNAMES: 'lezi-fun,Boss',
};
test('whitelist binding is case-insensitive, others rejected', () => {
  assert.equal(isAdminUsername('Lezi-Fun', env), true);
  assert.equal(isAdminUsername('boss', env), true);
  assert.equal(isAdminUsername('someone', env), false);
  assert.equal(createSession('someone', env), null);
});
test('session roundtrip, tamper and expiry rejected', () => {
  const s = createSession('lezi-fun', env, 1000);
  assert.deepEqual(verifySession(s, env, 2000), { username: 'lezi-fun', admin: true });
  assert.equal(verifySession(s + 'x', env, 2000), null);
  assert.equal(verifySession(s, env, 1000 + 8 * 86400e3), null);
  assert.equal(verifySession(s, { ...env, NODELOC_ADMIN_USERNAMES: 'other' }, 2000), null);
});
test('authorize URL uses nloc.cc callback', () => {
  const u = new URL(authorizeURL('st', env));
  assert.equal(u.searchParams.get('redirect_uri'), 'https://nloc.cc/api/auth/nodeloc/callback');
  assert.equal(u.searchParams.get('state'), 'st');
});
