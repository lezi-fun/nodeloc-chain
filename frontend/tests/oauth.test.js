import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeURL } from '../src/server/oauth.js';

const env = { NODELOC_CLIENT_ID: 'cid', NODELOC_CLIENT_SECRET: 'secret' };
test('authorize URL uses nloc.cc callback', () => {
  const u = new URL(authorizeURL('st', env));
  assert.equal(u.searchParams.get('redirect_uri'), 'https://nloc.cc/api/auth/nodeloc/callback');
  assert.equal(u.searchParams.get('state'), 'st');
});
