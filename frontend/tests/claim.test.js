import test from 'node:test';
import assert from 'node:assert/strict';
import { Wallet, Interface, verifyTypedData } from 'ethers';
import {
  issueVoucher,
  claimStatus,
  labelForUsername,
  rateLimited,
  sealCookie,
  openCookie,
  hotAddress,
} from '../src/server/claim.js';

const hot = Wallet.createRandom();
const env = {
  CLAIM_SIGNER_PRIVATE_KEY: hot.privateKey,
  NODELOC_CLIENT_ID: 'cid',
  NODELOC_CLIENT_SECRET: 'secret',
};
const registrar = new Interface([
  'function claimSigner() view returns(address)',
  'function resolveIdentity(string) view returns(address)',
]);
const ZERO = '0x' + '0'.repeat(40);
function mockRpc({ signer = hot.address, holder = ZERO } = {}) {
  return async (url, opts) => {
    const { params } = JSON.parse(opts.body);
    const data = params[0].data;
    const sel = data.slice(0, 10);
    const method =
      sel === registrar.getFunction('claimSigner').selector ? 'claimSigner' : 'resolveIdentity';
    const value = method === 'claimSigner' ? signer : holder;
    return {
      ok: true,
      json: async () => ({ result: registrar.encodeFunctionResult(method, [value]) }),
    };
  };
}
const claimant = '0x74063c4f9f815dfc218ad338e7ca32d838ef69aa';

test('username to label strict validation', () => {
  assert.equal(labelForUsername('Lezi-Fun'), 'lezi-fun');
  assert.equal(labelForUsername('alice_1'), null);
  assert.equal(labelForUsername('ab'), null);
  assert.equal(labelForUsername('admin'), null);
  assert.equal(labelForUsername('-alice'), null);
  assert.equal(labelForUsername(''), null);
});

test('status enabled only when on-chain claimSigner is hot wallet', async () => {
  assert.equal(hotAddress(env), hot.address.toLowerCase());
  assert.equal((await claimStatus(env, mockRpc())).enabled, true);
  assert.equal((await claimStatus(env, mockRpc({ signer: claimant }))).enabled, false);
  assert.equal((await claimStatus({}, mockRpc())).configured, false);
});

test('issue voucher signs EIP-712 recoverable to hot wallet', async () => {
  const v = await issueVoucher({ username: 'Alice', claimant }, env, mockRpc());
  assert.equal(v.label, 'alice');
  assert.equal(v.claimant, claimant);
  const recovered = verifyTypedData(
    {
      name: 'NodeLocRegistrar',
      version: '1',
      chainId: 20261212,
      verifyingContract: '0xbbb6ced77842c01a820cc04c698723166ca3889c',
    },
    {
      Claim: [
        { name: 'label', type: 'string' },
        { name: 'claimant', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    { label: v.label, claimant: v.claimant, deadline: v.deadline },
    v.signature,
  );
  assert.equal(recovered.toLowerCase(), hot.address.toLowerCase());
});

test('issue rejects claimed, invalid, not enabled', async () => {
  assert.equal(
    (await issueVoucher({ username: 'alice', claimant }, env, mockRpc({ holder: claimant })))
      .error,
    'already_claimed',
  );
  assert.equal((await issueVoucher({ username: 'a_b', claimant }, env, mockRpc())).error, 'invalid_username');
  assert.equal(
    (await issueVoucher({ username: 'alice', claimant: '0x123' }, env, mockRpc())).error,
    'invalid_claimant',
  );
  assert.equal(
    (await issueVoucher({ username: 'alice', claimant }, env, mockRpc({ signer: claimant })))
      .error,
    'not_enabled',
  );
});

test('rate limit and sealed cookie tamper/expiry', () => {
  const key = 'test-' + Math.random();
  for (let i = 0; i < 5; i++) assert.equal(rateLimited(key, 1000), false);
  assert.equal(rateLimited(key, 1000), true);
  const sealed = sealCookie({ intent: 'claim', claimant }, env, 600e3, 1000);
  assert.equal(openCookie(sealed, env, 2000).claimant, claimant);
  assert.equal(openCookie(sealed + 'x', env, 2000), null);
  assert.equal(openCookie(sealed, env, 1000 + 700e3), null);
});
