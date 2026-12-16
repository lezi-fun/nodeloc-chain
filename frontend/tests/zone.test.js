import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groups, kinds, samples, wireTypes } from '../src/lib/rdata.js';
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
    [row('a', 'TXT', '字'.repeat(683))],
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

test('every type offered by the editor round-trips without altering its wire bytes', () => {
  assert.deepEqual(Object.values(groups).flat().sort(), [...Object.keys(kinds), 'TYPE'].sort());
  assert.equal(new Set(Object.values(kinds)).size, Object.keys(kinds).length);
  const values = { A: '1.1.1.1', AAAA: '2606:4700:4700::1111', TXT: '字'.repeat(680) };
  for (const type of Object.keys(kinds)) {
    const item = row('@', type, values[type] ?? samples[type]);
    const wire = encode([item]);
    assert.deepEqual(decodeRows(wire), [item], type);
    assert.deepEqual(encode(decodeRows(wire)), wire, type);
  }
  for (const code of [...Object.keys(wireTypes), '65400']) {
    const x = { ...row('*.lab', 'TYPE', '\\# 4 deadbeef'), code };
    assert.deepEqual(decodeRows(encode([x])), [x]);
  }
  const binary = { host: 'test', kind: 16, priority: 0, ttl: 60, data: '0xff' };
  assert.deepEqual(encode(decodeRows([binary])), [binary]);
});

test('SRV, CAA, HTTPS, DS, null MX and opaque payloads use DNS network byte order', () => {
  const out = (type, value) => encode([row('@', type, value)])[0].data;
  assert.equal(out('SRV', '10 5 443 api.lezi.loc.'), '0x000a000501bb03617069046c657a69036c6f6300');
  assert.equal(out('CAA', '0 issue "ca.example"'), '0x0005697373756563612e6578616d706c65');
  assert.equal(out('HTTPS', '1 . port=443 alpn="h2,h3"'), '0x000100000100060268320268330003000201bb');
  assert.equal(out('DS', '12345 13 2 ' + 'ab'.repeat(32)), '0x30390d02' + 'ab'.repeat(32));
  assert.equal(out('MX', '.'), '0x2e');
  const raw = { ...row('*', 'TYPE', '00 FF ab cd'), code: '65401' };
  assert.equal(encode([raw])[0].data, '0x00ffabcd');
  for (const svc of [
    '0 example.org',
    '1 . mandatory=alpn,port alpn=h3 no-default-alpn port=443 ipv4hint=1.1.1.1 ipv6hint=2606:4700:4700::1111 ech=AQID key65400=0xdeadbeef',
  ]) {
    const wire = encode([row('svc', 'SVCB', svc)]);
    assert.equal(decodeRows(wire)[0].raw, undefined);
    assert.deepEqual(encode(decodeRows(wire)), wire);
  }
});

test('bad type codes, field arguments, wildcard positions and oversize zones fail before signing', () => {
  for (const code of [
    '0',
    '1',
    '5',
    '16',
    '41',
    '128',
    '249',
    '250',
    '251',
    '252',
    '253',
    '254',
    '255',
    '65535',
    '66000',
    '-1',
    '2.5',
    '',
  ]) {
    assert.throws(() => encode([{ ...row('@', 'TYPE', 'deadbeef'), code }]));
  }
  for (const rows of [
    [row('old', 'DNAME', 'site.old.lezi.loc')],
    [row('old', 'DNAME', 'new.lezi.loc'), row('api.old', 'A', '1.1.1.1')],
    [row('bad.*', 'A', '1.1.1.1')],
    [row('*blog', 'A', '1.1.1.1')],
    [row('web', 'SOA', samples.SOA)],
    [row('@', 'SOA', samples.SOA), row('@', 'SOA', samples.SOA)],
    [row('_app._tcp', 'SRV', '0 10 65536 host.example')],
    [row('@', 'SRV', '10 80')],
    [row('@', 'CAA', '256 issue "test"')],
    [row('@', 'CAA', '0 issue "bad')],
    [row('@', 'DS', '12 13 2 ff')],
    [row('@', 'DNSKEY', '256 3 13 ???')],
    [row('@', 'HTTPS', '0 foo.org alpn=h2')],
    [row('@', 'SVCB', '1 . port=40 port=81')],
    [row('@', 'HTTPS', '1 . no-default-alpn')],
    [row('@', 'HTTPS', '1 . mandatory=port alpn=h2')],
    [row('@', 'MX', '.', '60', '1')],
    [row('@', 'MX', '.'), row('@', 'MX', 'mail.example.org')],
    [{ ...row('@', 'TYPE', '\\# 7 abcd'), code: '65400' }],
    Array.from({ length: 7 }, (_, i) => row('txt' + i, 'TXT', 'a'.repeat(2048))),
  ])
    assert.throws(() => encode(rows));
});

test('wallet binding round-trips through _wallet TXT and splits from DNS rows', async () => {
  const { boundWallet, splitWalletRows, walletRow } = await import('../src/lib/zone.js');
  const addr = '0x74063c4f9f815dfc218ad338e7ca32d838ef69aa';
  const encoded = encode([a, walletRow(addr)]);
  assert.equal(boundWallet(encoded), addr);
  const split = splitWalletRows(decodeRows(encoded));
  assert.equal(split.wallet, addr);
  assert.equal(split.rows.length, 1);
  assert.equal(boundWallet(encode([a])), '');
  assert.equal(boundWallet([{ host: '_wallet', kind: 16, data: '0x1234' }]), '');
});
