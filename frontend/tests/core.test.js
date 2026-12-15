import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromHost } from '../src/server/gateway.js';
import { database, status } from '../src/server/db.js';
import { height, sync } from '../scripts/indexer.js';
import { parseName, targetUrl, validHome } from '../src/lib/names.js';
import { ago, heightKey, intervals, reward, time, units } from '../src/lib/format.js';
import { registrar, createReader, typedVoucher, voucher } from '../src/lib/domains.js';
import { CHAIN, CHAIN_ID, REGISTRAR, RESOLVER, ZERO, switchNetwork } from '../src/lib/network.js';

const owner = '0x' + '1'.repeat(40);
const hash = (value) => '0x' + value.repeat(64);
test('quick search and both gateway namespaces agree', () => {
  for (const [input, domain, host] of [
    [' LeZi ', 'lezi.loc', 'lezi.nloc.cc'],
    ['LEZI.loc', 'lezi.loc', 'lezi.nloc.cc'],
    ['https://alice_nl.nloc.cc/', 'alice.nodeloc', 'alice_nl.nloc.cc'],
    ['ab-12.nodeloc', 'ab-12.nodeloc', 'ab-12_nl.nloc.cc'],
  ]) {
    const parsed = parseName(input, true);
    assert.equal(parsed.domain, domain);
    assert.equal(parsed.host, host);
    assert.equal(fromHost(host + ':3000'), domain);
    assert.equal(fromHost(domain + '.lezi.chat'), domain);
    assert.equal(fromHost(domain), domain);
  }
  for (const bad of [
    'a',
    'admin',
    '-abc',
    'alice..loc',
    'alice.loc/xx',
    'alice.cc',
    'alice.nloc.cc.evil',
    'a'.repeat(33),
  ])
    assert.equal(parseName(bad, true), null);
  assert.equal(fromHost('alice.nloc.cc.invalid'), null);
  assert.equal(fromHost('alice_nl.localhost:3000'), 'alice.nodeloc');
});

test('record conversion preserves valid paths and refuses self redirects, credentials and traversal', () => {
  const convert = (raw) => targetUrl(raw, 'lezi.loc');
  const cid = 'Qm' + 'a'.repeat(44),
    tx = 'X'.repeat(43);
  assert.equal(convert('ipfs://' + cid + '/hi?q=1#p'), 'https://dweb.link/ipfs/' + cid + '/hi?q=1#p');
  assert.equal(convert('ipns://example.org/blog'), 'https://dweb.link/ipns/example.org/blog');
  assert.equal(convert('ar://' + tx), 'https://arweave.net/' + tx);
  assert.equal(convert('https://example.org/域名'), 'https://example.org/%E5%9F%9F%E5%90%8D');
  for (const bad of [
    'http://lezi.loc',
    'https://LEZI.nloc.cc./a',
    'https://lezi.loc.lezi.chat/',
    'https://a:b@host.com',
    'javascript:alert(1)',
    'ipfs://bad',
    'ipns://example.org/%2E./outside',
    'ar://t',
    'https://example.org/' + 'a'.repeat(500),
  ])
    assert.throws(() => convert(bad));
  assert.equal(validHome('https://example.org/\r\nx'), false);
});

test('explorer values keep exact wei, reward boundaries, UTC+8 and gaps in time series', () => {
  assert.equal(units('1000000000000000000001'), '1,000.000000000000000001');
  assert.equal(units(21000n), '0.000000000000021');
  assert.equal(units(1, 9, false), '0.000000001');
  assert.deepEqual([0, 6499, 6500, 32999, 33000].map(reward), ['0', '2', '0.02', '0.02', '0.1']);
  assert.equal(time(0), '1970-01-01 08:00:00');
  assert.equal(ago(4, 3), '0 秒前');
  assert.equal(heightKey('#123,456'), '123456');
  for (const value of ['#1,23', '9223372036854775808', '1e3', '-2'])
    assert.equal(heightKey(value), null);
  assert.deepEqual(
    intervals([
      { number: 6, timestamp: 60 },
      { number: 5, timestamp: 52 },
      { number: 4, timestamp: 40 },
      { number: 2, timestamp: 10 },
    ]),
    [
      { height: 5, delta: 12 },
      { height: 6, delta: 8 },
    ],
  );
});

test('wallet adds the specified chain only when the network is missing', async () => {
  const calls = [];
  assert.equal(Number(CHAIN.chainId), CHAIN_ID);
  await switchNetwork({
    request: async ({ method, params }) => {
      calls.push(method);
      if (calls.length === 1) throw { code: 4902 };
      if (calls.length === 2) assert.deepEqual(params, [CHAIN]);
    },
  });
  assert.deepEqual(calls, [
    'wallet_switchEthereumChain',
    'wallet_addEthereumChain',
    'wallet_switchEthereumChain',
  ]);
  await assert.rejects(
    switchNetwork({
      request: async () => {
        throw { code: 4001 };
      },
    }),
    { code: 4001 },
  );
});

test('identity claim vouchers bind the account, label, domain separator and expiry', () => {
  const deadline = Math.floor(Date.now() / 1000) + 3600;
  const details = {
    label: 'alice',
    claimant: owner,
    deadline,
    signature: '0x' + 'a'.repeat(130),
    chainId: CHAIN_ID,
    contract: REGISTRAR,
  };
  const parse = (extra) => voucher(JSON.stringify({ ...details, ...extra }), 'alice', owner);
  assert.deepEqual(parse({}), ['alice', BigInt(deadline), details.signature]);
  for (const extra of [
    { deadline: 1 },
    { claimant: ZERO },
    { label: 'other' },
    { contract: RESOLVER },
    { chainId: 1 },
    { signature: 'bad' },
  ])
    assert.throws(() => parse(extra));
  const typed = typedVoucher('alice', owner, deadline);
  assert.equal(typed.domain.chainId, CHAIN_ID);
  assert.equal(typed.domain.verifyingContract, REGISTRAR);
  assert.equal(typed.message.claimant, owner);
});

test('owned names scan paginates and checks incoming transfers and registration events', async () => {
  const make = (name, args) => ({
    address: REGISTRAR,
    ...registrar.encodeEventLog(registrar.getEvent(name), args),
  });
  let calls = 0;
  const scan = createReader(
    async (method, args) => {
      if (method === 'eth_blockNumber') return '0x186a0';
      assert.equal(method, 'eth_getLogs');
      const [filter] = args;
      assert.equal(filter.address, REGISTRAR);
      assert.equal(filter.topics.at(-1), '0x' + '0'.repeat(24) + owner.slice(2));
      calls++;
      if (Number(filter.toBlock) !== 100000) return [];
      return filter.topics.length === 3
        ? [
            make('Transferred', [true, 'other', ZERO, owner]),
            make('Transferred', [false, 'gone', owner, ZERO]),
          ]
        : [
            make('LocRegistered', ['lezi', owner, 100, 123]),
            { ...make('IdentityClaimed', ['removed', owner]), removed: true },
          ];
    },
    REGISTRAR,
    RESOLVER,
    '',
  ).scan;
  const result = await scan(owner);
  assert.equal(calls, 20);
  assert.equal(result.cursor, 0);
  assert.equal(result.partial, false);
  assert.deepEqual([...result.names], ['lezi.loc', 'other.nodeloc']);
  assert.equal((await scan(owner, result.cursor)).cursor, null);
  const partial = await createReader(async () => null, REGISTRAR, RESOLVER, '').scan(owner, 10);
  assert.equal(partial.partial, true);
});

test('SQLite index resumes, verifies node identity and replaces a fork only with usable receipts', async (t) => {
  const db = database(':memory:');
  t.after(() => db.close());
  let chain = CHAIN.chainId,
    tip = '0x1',
    missing = true,
    head = hash('b'),
    tx = hash('c'),
    genesis = hash('a');
  const rpc = async (method, params) => {
    if (method === 'eth_chainId') return chain;
    if (method === 'eth_blockNumber') return tip;
    if (method === 'eth_getTransactionReceipt')
      return missing ? null : { blockHash: head, transactionHash: tx, status: '0x1', gasUsed: '0x5208' };
    assert.equal(method, 'eth_getBlockByNumber');
    return Number(params[0]) === 0
      ? { number: '0x0', hash: genesis, parentHash: hash('0'), transactions: [] }
      : {
          number: '0x1',
          hash: head,
          parentHash: genesis,
          transactions: [{ hash: tx, from: owner, to: ZERO, value: '0x10000000000000001' }],
        };
  };
  const check = (expected) => {
    assert.equal(height(db), 1);
    assert.deepEqual(status(db), { indexed_height: 1, total_txs: 1 });
    const row = db.prepare('SELECT hash,value FROM txs').get();
    assert.equal(row.hash, expected);
    assert.equal(row.value, '18446744073709551617');
  };
  await assert.rejects(sync(db, rpc), /Receipt/);
  assert.deepEqual(status(db), { indexed_height: 0, total_txs: 0 });
  assert.equal(height(db), 0);
  missing = false;
  await sync(db, rpc);
  await sync(db, rpc);
  check(tx);
  const old = tx;
  head = hash('d');
  tx = hash('e');
  missing = true;
  await assert.rejects(sync(db, rpc), /Receipt/);
  check(old);
  missing = false;
  await sync(db, rpc);
  check(tx);
  tip = '0x0';
  await assert.rejects(sync(db, rpc), /behind/);
  check(tx);
  tip = '0x1';
  chain = '0x1';
  await assert.rejects(sync(db, rpc), /chain ID/);
  check(tx);
  chain = CHAIN.chainId;
  head = hash('f');
  genesis = hash('0');
  await assert.rejects(sync(db, rpc), /Genesis mismatch/);
  check(tx);
});
