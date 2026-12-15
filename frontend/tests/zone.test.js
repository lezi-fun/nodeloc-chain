import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeRows, encodeRows, gatewayTarget } from '../src/lib/zone.js';

const encode = (rows) => encodeRows(rows, 'lezi.loc');
const row = (host, type, value, ttl = '60', priority = '0') => ({ host, type, value, ttl, priority });
const a = row('@', 'A', '1.1.1.1');
const aaaa = row('@', 'AAAA', '2606:4700:4700::1111');

test('DNS editor preserves five RR types, multi-label subdomains, MX priority and UTF-8 text', () => {
  const rows = [
    a,
    aaaa,
    row('cdn', 'CNAME', 'cdn.example.org'),
    row('', 'MX', 'mail.example.org', '120', '5'),
    row('_acme-challenge.blog', 'TXT', '验证'),
  ];
  const encoded = encode(rows);
  assert.deepEqual(
    decodeRows(encoded),
    rows.map((r) => ({ ...r, host: r.host || '@' })),
  );
  assert.equal(encoded[0].data, '0x01010101');
  assert.equal(encoded[3].priority, 5);
});

test('conflicting records, alias loops, malformed values and excessive rows fail before signing', () => {
  for (const rows of [
    [a, a],
    [a, { ...a, ttl: '40', value: '8.8.8.8' }],
    [a, row('@', 'CNAME', 'cdn.example.org')],
    [row('a', 'CNAME', 'b.lezi.loc'), row('b', 'CNAME', 'a.lezi.loc')],
    [row('a', 'CNAME', 'a.lezi.loc')],
    [row('a..b', 'A', '1.1.1.1')],
    [row('a', 'TXT', '字'.repeat(86))],
    [row('@', 'A', '0x7f000001')],
    [row('abc', 'AAAA', 'fe80::1%eth0')],
    [row('a', 'MX', 'mx.example.org', '60', '65536')],
    [row('@', 'CNAME', 'https://example.org')],
    Array(25).fill(a),
  ])
    assert.throws(() => encode(rows));
});

test('Web3 wins over A when selected and DNS redirects are restricted to public apex IPs', () => {
  const target = (uri, rows = [aaaa, a]) => gatewayTarget(uri, encode(rows), 'lezi.loc');
  assert.equal(target('dns'), 'http://1.1.1.1/');
  assert.equal(target('dns', [aaaa]), 'http://[2606:4700:4700::1111]/');
  assert.equal(
    target('ipns://example.org/a b?q=2&v=3'),
    'https://dweb.link/ipns/example.org/a%20b?q=2&v=3',
  );
  const cid = 'Qm' + 'a'.repeat(44);
  assert.equal(target('ipfs://' + cid + '/home'), 'https://dweb.link/ipfs/' + cid + '/home');
  assert.equal(target('ar://' + 'X'.repeat(43)), 'https://arweave.net/' + 'X'.repeat(43));
  assert.equal(target(''), '');
  assert.throws(() => target('dns', [{ ...a, host: 'blog' }]));
  for (const value of [
    '0.0.0.0',
    '169.254.169.254',
    '127.0.0.1',
    '10.0.0.1',
    '192.168.1.1',
    '::1',
    '::ffff:127.0.0.1',
    'fc00::1',
  ]) {
    assert.throws(() => target('dns', [row('@', value.includes(':') ? 'AAAA' : 'A', value)]));
  }
  for (const uri of ['ipfs://bad', 'ipns://example.org/%2e./outside', 'ar://bad', 'https://example.org'])
    assert.throws(() => target(uri));
});
