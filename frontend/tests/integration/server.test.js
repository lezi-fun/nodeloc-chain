import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { database } from '../../src/server/db.js';
import { registrar, resolver } from '../../src/lib/domains.js';
import { ZERO, REGISTRAR, RESOLVER } from '../../src/lib/network.js';

const address = '0x' + '1'.repeat(40),
  recipient = '0x' + '2'.repeat(40);
const tx = '0x' + '3'.repeat(64),
  block = '0x' + '4'.repeat(64);
const pending = '0x' + 'a'.repeat(64);
const dir = mkdtempSync(join(tmpdir(), 'nodeloc-test-'));
const dbPath = join(dir, 'explorer.db');
let port,
  child,
  stub,
  log = '';
function seed() {
  const db = database(dbPath);
  for (let n = 6500; n <= 6526; n++) {
    db.prepare('INSERT INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
      n,
      n === 6526 ? block : '0x' + String(n).padStart(64, '0'),
      '0x' + '0'.repeat(64),
      address,
      1700000000 + (n - 6500) * 15,
      21000,
      30000000,
      '900',
      160,
      Number(n === 6526),
      '1',
    );
  }
  db.prepare('INSERT INTO txs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(
    tx,
    6526,
    0,
    address,
    recipient,
    '1000000000000000000',
    21000,
    '1',
    '1',
    21000,
    1,
    null,
    '0x' + 'af'.repeat(120),
    0,
    2,
  );
  db.close();
}
function result({ method, params }) {
  if (method === 'eth_call') {
    const [{ to, data }] = params;
    const abi = to === REGISTRAR ? registrar : to === RESOLVER ? resolver : null;
    const parsed = abi.parseTransaction({ data });
    const { name } = parsed,
      args = [...parsed.args];
    const values = {
      resolveLoc: args[0] === 'empty' ? ZERO : address,
      resolveIdentity: ZERO,
      locExpiry: args[0] === 'empty' ? 0 : 2100000000,
      priceOf: 10n ** 20n,
      getRecord:
        args[1] === 'alice'
          ? 'https://example.org/a'
          : args[1] === 'loop'
            ? 'https://loop.nloc.cc/'
            : '',
    };
    return abi.encodeFunctionResult(name, [values[name]]);
  }
  return {
    eth_blockNumber: '0x197e',
    eth_getBalance: '0x3782dace9d900000',
    eth_getCode: '0x',
    eth_getTransactionCount: '0x1',
    eth_getTransactionByHash: params[0] === pending ? { blockNumber: null } : null,
  }[method];
}
async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}
function get(path, host = '127.0.0.1', method = 'GET', headers = {}) {
  return new Promise((resolve, reject) => {
    const req = request(
      { host: '127.0.0.1', port, path, method, headers: { ...headers, host: host + ':' + port } },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (body += chunk));
        res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}
let offline = false;
before(async () => {
  seed();
  stub = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try {
      if (offline) {
        res.writeHead(503);
        res.end();
        return;
      }
      const q = JSON.parse(raw);
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ id: q.id, jsonrpc: '2.0', result: result(q) }));
    } catch (error) {
      console.error(error);
      res.writeHead(500);
      res.end();
    }
  });
  const rpcPort = await listen(stub);
  const tmp = createServer();
  port = await listen(tmp);
  tmp.close();
  child = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)],
    {
      env: {
        ...process.env,
        DB_PATH: dbPath,
        RPC_URL: 'http://127.0.0.1:' + rpcPort,
        SITE_ROLE: '',
        NEXT_TELEMETRY_DISABLED: '1',
      },
    },
  );
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (b) => (log += b));
  for (let n = 0; n < 80; n++) {
    try {
      if ((await get('/healthz')).code === 200) return;
    } catch {}
    await wait(100);
  }
  throw Error('Could not start Next.js ' + log);
});
after(async () => {
  if (child && child.exitCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  stub?.close();
  rmSync(dir, { recursive: true, force: true });
  if (/Error:|TypeError:/.test(log)) console.log(log.slice(-1800));
});
function doc(res, code = 200) {
  assert.equal(res.code, code, res.body.slice(0, 280) + ' ' + log.slice(-400));
  return new JSDOM(res.body).window.document;
}
test('navigation, controls, artwork and style rules match the legacy sources', async () => {
  const read = (file) => readFileSync(new URL('../../../' + file, import.meta.url), 'utf8');
  const css = (key) => read('frontend/public/styles/' + key + '.css');
  const normalized = (text) => text.trim().replace(/\s+/g, ' ');
  for (const [route, key, selector] of [
    [
      '/',
      'index',
      'main h1,main h2,main h3,.domain-bar button,.metrics div,.prices div,.card-label,.lead,.actions a',
    ],
    ['/add', 'add', 'main h1,main h2,.card-label,.param-table tr,.notice,.lead,.card-actions a'],
    [
      '/names',
      'names',
      '#mine h1,#my-connect,#my-status,#search-heading,#queryBtn,#search-help,.rules,.card-label,#wallet-heading,#contracts-heading',
    ],
  ]) {
    const html = read('web/' + key + '.html');
    const before = new JSDOM(html).window.document;
    const after = doc(await get(route));
    const describe = (d) =>
      Array.from(d.querySelectorAll('header a,footer a,' + selector), (el) => [
        el.localName,
        el.className,
        el.getAttribute('href'),
        el.textContent.replace(/\s+/g, ''),
      ]);
    const expected = describe(before);
    if (key === 'names') {
      // The Next.js wallet has a transfer panel in addition to the legacy controls.
      const contracts = expected.findIndex((row) => row[0] === 'h2' && row[3] === '合约地址');
      assert.notEqual(contracts, -1);
      expected.splice(contracts + 1, 0, ['div', 'card-label', null, '03/转账']);
      const send = after.querySelector('section[aria-labelledby="send-heading"]');
      assert.ok(send.querySelector('input#sendTo'));
      assert.ok(send.querySelector('input#sendAmount[inputmode="decimal"]'));
      assert.ok(send.querySelector('button.primary:disabled'));
      assert.ok(after.querySelector('link[href="/styles/domains.css"]'));
    }
    assert.deepEqual(describe(after), expected, key);
    assert.equal(after.title, before.title);
    if (key === 'index') {
      const paths = (d) =>
        Array.from(d.querySelectorAll('.hero svg path'), (el) => el.getAttribute('d'));
      assert.deepEqual(paths(after), paths(before));
    }
    assert.equal(
      normalized(css('base') + css(key)),
      normalized(before.querySelector('style').textContent),
    );
  }
  for (const [key, variable] of [
    ['explorer', 'CSS'],
    ['gateway', 'PAGE_STYLE'],
  ]) {
    const old = read(key + '/' + key + '.py')
      .split(variable + ' = """')[1]
      .split('"""')[0];
    assert.equal(normalized(css(key).replace('#__next{display:contents}', '')), normalized(old));
  }
});
test('site routes render their original controls on the server', async () => {
  const index = doc(await get('/'));
  assert.equal(index.querySelectorAll('.hero-slice').length, 3);
  assert.ok(index.querySelector('#quick-name'));
  assert.ok(index.querySelector('link[href="/styles/base.css"]'));
  assert.equal(doc(await get('/add')).querySelectorAll('button.copy').length, 5);
  assert.equal(
    doc(await get('/names?view=mine')).querySelector('[aria-current=page]').textContent,
    '我的',
  );
  assert.ok(doc(await get('/names?name=lezi.loc')).querySelector('#labelInput').value === 'lezi.loc');
});
test('legacy paths, viewport, shared assets and routing hints', async () => {
  const headers = { 'x-nodeloc-view': 'explorer' };
  assert.ok(doc(await get('/', 'nloc.cc', 'GET', headers)).querySelector('#quick-name'));
  assert.ok(doc(await get('/index.html')).querySelector('#quick-name'));
  const names = doc(await get('/names.html?name=lezi.loc'));
  assert.ok(names.querySelector('#queryBtn.primary'));
  assert.match(names.querySelector('meta[name=viewport]').content, /interactive-widget=resizes-content/);
  assert.ok(doc(await get('/add.html')).querySelector('#add-title'));
  const explorer = doc(await get('/', 'explorer.nloc.cc'));
  assert.match(explorer.querySelector('meta[name=viewport]').content, /initial-scale=1/);
  assert.match(
    (await get('/styles/gateway.css', 'alice.nloc.cc', 'GET', headers)).headers['content-type'],
    /text\/css/,
  );
  assert.match((await get('/icon.svg', 'explorer.nloc.cc')).headers['content-type'], /image\/svg/);
  assert.match(
    doc(await get('/address/0x32348431b942d93bc05a731881679fd1854b322a')).body.textContent,
    /社区金库/,
  );
});
test('explorer host and path share real SQLite data and a contiguous interval chart', async () => {
  for (const [path, host] of [
    ['/explorer', 'localhost'],
    ['/', 'explorer.nloc.cc'],
  ]) {
    const d = doc(await get(path, host));
    assert.equal(d.querySelectorAll('.bar').length, 26);
    assert.match(d.querySelector('#node-state').textContent, /高度一致/);
    assert.match(d.querySelector('#stats').textContent, /6,526/);
    assert.equal(
      d.querySelector('.brand').getAttribute('href'),
      host === 'localhost' ? '/explorer' : '/',
    );
  }
});
test('preserves old overview fragments, JSON data refresh and monitoring endpoint', async () => {
  const res = await get('/api/overview');
  assert.equal(res.headers['cache-control'], 'no-store');
  const view = JSON.parse(res.body);
  assert.equal(view.chart.match(/class="bar"/g).length, 26);
  assert.match(view.chart, /15.0 秒/);
  assert.ok(view.activity.includes(tx));
  assert.equal(JSON.parse((await get('/api/overview?format=data')).body).blocks.length, 27);
  assert.deepEqual(JSON.parse((await get('/api/status')).body), { indexed_height: 6526, total_txs: 1 });
});
test('pagination, details, UTC+8, address directions and precise fees', async () => {
  assert.ok(doc(await get('/blocks')).querySelector('a[href="/blocks?page=1"]'));
  assert.ok(doc(await get('/blocks?page=1')).querySelector('a[href="/block/6500"]'));
  assert.ok(doc(await get('/txs')).querySelector('a[href="/tx/' + tx + '"]'));
  for (const id of ['6526', block]) {
    const d = doc(await get('/block/' + id));
    assert.match(d.body.textContent, /2023-11-15 06:19:50/);
    assert.match(d.body.textContent, /0.000000000000021 NLOC/);
    assert.doesNotMatch(d.querySelector('.pager').textContent, /下一块/);
  }
  const details = doc(await get('/tx/' + tx));
  assert.match(details.body.textContent, /0.000000001 gwei/);
  assert.ok(details.querySelector('details summary'));
  for (const [a, direction] of [
    [address, '转出'],
    [recipient, '转入'],
  ]) {
    const d = doc(await get('/address/' + a));
    assert.match(d.body.textContent, /4 NLOC/);
    assert.ok(d.body.textContent.includes(direction));
  }
});
test('search redirects, error codes and pending transactions leave the index unchanged', async () => {
  for (const [q, path] of [
    ['%236%2C526', '/block/6526'],
    [address, '/address/' + address],
    [tx, '/tx/' + tx],
    [block, '/block/' + block],
    [pending, '/tx/' + pending],
  ]) {
    const r = await get('/search?q=' + q);
    assert.equal(r.code, 302);
    assert.equal(r.headers.location, path);
  }
  for (const path of ['/search?q=wrong', '/tx/bad', '/address/0x23', '/block/' + '9'.repeat(31)])
    assert.equal((await get(path)).code, 400);
  assert.equal((await get('/block/999999')).code, 404);
  assert.equal((await get('/missing-path', 'explorer.nloc.cc')).code, 404);
  assert.match(doc(await get('/tx/' + pending)).body.textContent, /等待打包/);
  assert.equal(JSON.parse((await get('/api/status')).body).indexed_height, 6526);
});
test('gateway handles wildcard hosts, redirects, namespace, invalid names, loops and HEAD', async () => {
  for (const host of ['alice.nloc.cc', 'alice.loc.lezi.chat', 'alice.loc']) {
    for (const verb of ['GET', 'HEAD']) {
      const r = await get('/anything', host, verb);
      assert.equal(r.code, 302, r.body.slice(0, 380));
      assert.equal(r.headers.location, 'https://example.org/a');
      assert.equal(r.headers['cache-control'], 'no-store');
      if (verb === 'HEAD') assert.equal(r.body, '');
    }
  }
  for (const [host, name] of [
    ['lezi.nloc.cc', 'lezi.loc'],
    ['alice_nl.nloc.cc', 'alice.nodeloc'],
    ['empty.localhost', 'empty.loc'],
  ]) {
    const d = doc(await get('/', host));
    assert.equal(d.querySelector('h1').textContent, name);
    assert.ok(d.querySelector('.btn').href.endsWith('?name=' + name));
  }
  assert.match(doc(await get('/', 'loop.nloc.cc')).body.textContent, /指向自身/);
  assert.equal((await get('/', 'ab.nloc.cc')).code, 400);
  assert.equal((await get('/', 'lezi.nloc.cc', 'POST')).code, 405);
  assert.equal((await get('/healthz', 'lezi.nloc.cc')).body, 'ok\n');
});

test('an unavailable RPC keeps the indexed dashboard readable and prevents gateway redirects', async () => {
  offline = true;
  try {
    // Let the shared 2 s overview cache expire.
    await wait(2100);
    const view = doc(await get('/explorer'));
    assert.match(view.querySelector('#node-state').textContent, /节点暂不可用/);
    assert.match(view.querySelector('#stats').textContent, /6,526/);
    const unavailable = await get('/', 'offline.nloc.cc');
    assert.equal(unavailable.code, 502);
    assert.equal(unavailable.headers.location, undefined);
  } finally {
    offline = false;
  }
});
