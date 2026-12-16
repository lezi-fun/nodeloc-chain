// Exercise both gateway implementations and DNS with a private chain and a production Next build.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { setTimeout as wait } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ethers } from 'ethers';
import { encodeRows } from '../src/lib/zone.js';
import { kinds, samples } from '../src/lib/rdata.js';
const require = createRequire(new URL('../../contracts/domain-nft/package.json', import.meta.url));
const ganache = require('ganache'),
  compile = require('./compile.cjs');

test('both gateways, explorer and DNS agree on the same live local registration', async (t) => {
  const chain = ganache.provider({
    chain: { chainId: 20261212, hardfork: 'merge' },
    wallet: { defaultBalance: 100000 },
    logging: { quiet: true },
  });
  // Expose only reads to the two gateways. The signer stays in this process.
  const server = createServer(async (req, res) => {
    try {
      let body = '';
      for await (const chunk of req) body += chunk;
      const { method, params, id } = JSON.parse(body);
      assert.ok(
        ['eth_chainId', 'eth_call', 'eth_getBalance', 'eth_getTransactionCount', 'eth_getCode'].includes(
          method,
        ),
      );
      const result = await chain.request({ method, params });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ jsonrpc: '2.0', id, result }));
    } catch (err) {
      res.writeHead(500);
      res.end(err.message);
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const rpc = 'http://127.0.0.1:' + server.address().port;
  const dir = mkdtempSync(join(tmpdir(), 'zone-test-'));
  const provider = new ethers.BrowserProvider(chain, undefined, { cacheTimeout: -1 });
  provider.pollingInterval = 20;
  let child;
  t.after(async () => {
    if (child && child.exitCode === null) {
      child.kill();
      await once(child, 'exit');
    }
    provider.destroy();
    server.close();
    await chain.disconnect();
    rmSync(dir, { recursive: true, force: true });
  });
  const owner = await provider.getSigner(0),
    treasury = await provider.getSigner(1);
  const artifact = compile();
  async function deploy(name, ...args) {
    const { abi, bytecode } = artifact[name];
    return (await new ethers.ContractFactory(abi, bytecode, owner).deploy(...args)).waitForDeployment();
  }
  const r = await deploy('NodeLocRegistrar', owner.address, treasury.address, owner.address);
  const resolver = await deploy('NodeLocResolver', r.target);
  const nft = await deploy('NodeLocDomainNFT', r.target, resolver.target);
  const zone = new ethers.Contract(await nft.zone(), artifact.NodeLocZone.abi, owner);
  const more = encodeRows(
    [
      { host: '_app._tcp', type: 'SRV', value: '10 5 443 api.lezi.loc', ttl: '60' },
      { host: '@', type: 'CAA', value: '0 issue "ca.example"', ttl: '60' },
      { host: '@', type: 'HTTPS', value: '1 . alpn=h2,h3 port=443', ttl: '60' },
      { host: '*.lab', type: 'TYPE', code: '65401', value: 'deadbeef', ttl: '60' },
      { host: '_key', type: 'TXT', value: 'k'.repeat(600), ttl: '60' },
    ],
    'lezi.loc',
  );
  const targets = {
    lezi: 'https://dweb.link/ipns/example.org/docs',
    ipsite: 'http://1.1.1.1/',
    oldsite: 'https://example.org/old',
  };
  for (const label of Object.keys(targets)) {
    const value = await r.priceOf(label);
    if (label === 'oldsite') {
      await (await r.registerLoc(label, { value })).wait();
      await (await resolver.setRecord(1, label, targets[label])).wait();
    } else {
      await (await nft.registerLocNFT(label, { value })).wait();
      await (
        await zone.setZone(
          1,
          label,
          0,
          [
            ['', 1, 0, 60, '0x01010101'],
            ['blog', 1, 0, 60, '0x08080808'],
            ...(label === 'lezi' ? more : []),
          ],
          label === 'lezi' ? 'ipns://example.org/docs' : 'dns',
        )
      ).wait();
    }
  }
  // Publish each structured format using the actual editor encoder. Spread
  // the list across registrations so the per-zone record limit stays real.
  const checks = [];
  const types = Object.keys(kinds);
  for (let i = 0; i < types.length; i += 24) {
    const label = 'formats' + i;
    const rows = encodeRows(
      types.slice(i, i + 24).map((type) => ({
        host: type === 'SOA' ? '@' : type.toLowerCase(),
        type,
        ttl: '60',
        priority: '10',
        value: { A: '1.1.1.1', AAAA: '2606:4700:4700::1111', TXT: 'abc' }[type] ?? samples[type],
      })),
      label + '.loc',
    );
    await (await r.registerLoc(label, { value: await r.priceOf(label) })).wait();
    await (await zone.setZone(1, label, 0, rows, '', { gasLimit: 25000000 })).wait();
    for (const row of rows) {
      const name = [row.host, label, 'loc'].filter(Boolean).join('.');
      const expected =
        {
          5: '0363646e076578616d706c6503636f6d00',
          15: '000a046d61696c076578616d706c6503636f6d00',
          16: '03616263',
        }[row.kind] ?? row.data.slice(2);
      checks.push([name, row.kind, expected]);
    }
  }
  await (await zone.setPrimary(1, 'lezi')).wait();
  const env = {
    ...process.env,
    REGISTRAR_ADDRESS: r.target,
    RESOLVER_ADDRESS: resolver.target,
    DOMAIN_NFT_ADDRESS: nft.target,
    RPC_URL: rpc,
    DB_PATH: join(dir, 'test.db'),
    SITE_ROLE: '',
    NEXT_TELEMETRY_DISABLED: '1',
  };
  const script = [
    'import os,sys,json,struct',
    'sys.path[:0]=["../dns","../gateway"]',
    'import gateway, nodeloc_dns as dns',
    'from zone_records import wire_name',
    'gateway._check_config()',
    'def query(name,kind=1):',
    '    packet=struct.pack(">HHHHHH",1,256,1,0,0,0)+wire_name(name)+struct.pack(">HH",kind,1)',
    '    reply=dns.handle_query(packet)',
    '    assert reply[3]&15==0 and reply[6:8]==bytes([0,1])',
    '    start=len(packet)+12',
    '    assert int.from_bytes(reply[start-2:start],"big")==len(reply)-start',
    '    return reply[start:].hex()',
    'assert query("blog.lezi.loc")=="08080808"',
    'assert query("lezi.loc")=="01010101"',
    'assert query("_app._tcp.lezi.loc",33)=="000a000501bb03617069046c657a69036c6f6300"',
    'assert query("lezi.loc",257)=="0005697373756563612e6578616d706c65"',
    'assert query("lezi.loc",65)=="000100000100060268320268330003000201bb"',
    'assert query("node.lab.lezi.loc",65401)=="deadbeef"',
    'assert query("_key.lezi.loc",16)==("ff"+"6b"*255)*2+"5a"+"6b"*90',
    'for name,kind,expected in json.loads(sys.argv[1]):',
    '    assert query(name,kind)==expected, (name,kind)',
    'print(json.dumps({s:gateway.lookup("loc",s)["record_url"] for s in ["lezi","ipsite","oldsite"]}))',
  ].join('\n');
  const py = await promisify(execFile)('python3', ['-c', script, JSON.stringify(checks)], { env });
  assert.deepEqual(JSON.parse(py.stdout), targets);
  const tmp = createServer();
  tmp.listen(0, '127.0.0.1');
  await once(tmp, 'listening');
  const port = tmp.address().port;
  tmp.close();
  child = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
    { env, stdio: 'inherit' },
  );
  function get(host, path = '/') {
    return new Promise((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ code: res.statusCode, location: res.headers.location, body }));
      });
      req.on('error', reject);
      req.end();
    });
  }
  for (let i = 0; i < 100; i++) {
    try {
      if ((await get('localhost', '/healthz')).code === 200) break;
    } catch {}
    await wait(100);
  }
  for (const [label, target] of Object.entries(targets)) {
    const res = await get(label + '.nloc.cc');
    assert.equal(res.code, 302);
    assert.equal(res.location, target);
  }
  const addr = owner.address.toLowerCase();
  assert.equal((await get('explorer2.nloc.cc', '/search?q=lezi.loc')).location, '/address/' + addr);
  const account = await get('explorer2.nloc.cc', '/address/' + addr);
  assert.equal(account.code, 200);
  assert.ok(account.body.includes('>lezi.loc</span>'));
});
