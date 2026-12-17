// Render the React client against local, real contracts. Never use an injected external wallet.
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import { ethers } from 'ethers';
const require = createRequire(new URL('../../../contracts/domain-nft/package.json', import.meta.url));
const compile = require('./compile.cjs');
const ganache = require('ganache');

test('authorized wallet, register, edit, decline, resume, mint, transfer and disconnect', async (t) => {
  const rpc = ganache.provider({
    chain: { chainId: 20261212, hardfork: 'merge' },
    wallet: { defaultBalance: 100000 },
    logging: { quiet: true },
  });
  t.after(() => rpc.disconnect());
  const p = new ethers.BrowserProvider(rpc, undefined, { cacheTimeout: -1 });
  p.pollingInterval = 25;
  const alice = await p.getSigner(0),
    bob = await p.getSigner(1);
  const artifact = compile();
  async function deploy(name, ...args) {
    const { abi, bytecode } = artifact[name];
    return (await new ethers.ContractFactory(abi, bytecode, alice).deploy(...args)).waitForDeployment();
  }
  const r = await deploy('NodeLocRegistrar', alice.address, bob.address, bob.address);
  const s = await deploy('NodeLocResolver', r.target);
  const nft = await deploy('NodeLocDomainNFT', r.target, s.target);
  process.env.NEXT_PUBLIC_REGISTRAR_ADDRESS = r.target;
  process.env.NEXT_PUBLIC_RESOLVER_ADDRESS = s.target;
  process.env.NEXT_PUBLIC_DOMAIN_NFT_ADDRESS = nft.target;
  const { verifyDeployment } = await import('../../scripts/verify-nft.js');
  await verifyDeployment(p, artifact.NodeLocDomainNFT);
  const dom = new JSDOM('<!DOCTYPE html><div id="root"></div>', {
    url: 'https://example.org/names?view=mine',
    pretendToBeVisual: true,
  });
  const { window: w } = dom;

  for (const key of [
    'window',
    'document',
    'history',
    'location',
    'localStorage',
    'sessionStorage',
    'Event',
    'HTMLElement',
    'FormData',
    'navigator',
  ]) {
    Object.defineProperty(globalThis, key, { value: w[key], configurable: true });
  }
  w.HTMLElement.prototype.scrollIntoView = () => {};
  w.HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
  };
  w.HTMLDialogElement.prototype.close = function () {
    this.open = false;
  };
  globalThis.confirm = () => true;
  const calls = [],
    sent = [],
    listeners = new Map();
  let stale = false;
  w.ethereum = {
    isMetaMask: true,
    on(event, fn) {
      listeners.set(event, fn);
    },
    removeListener(event) {
      listeners.delete(event);
    },
    async request({ method, params }) {
      calls.push(method);
      if (method === 'eth_accounts') return [alice.address];
      if (method === 'eth_chainId') return '0x135295c';
      if (method === 'eth_call') return stale ? '0x' + '0'.repeat(256) : rpc.request({ method, params });
      if (method === 'wallet_watchAsset') {
        assert.equal(params.type, 'ERC721');
        assert.equal(params.options.address, nft.target.toLowerCase());
        assert.ok(params.options.tokenId);
        return true;
      }
      assert.equal(method, 'eth_sendTransaction');
      assert.equal(params[0].from, alice.address.toLowerCase());
      const tx = await alice.sendTransaction(params[0]);
      sent.push(params[0]);
      await tx.wait();
      return tx.hash;
    },
  };
  let receiptGate;
  globalThis.fetch = async (url, { body }) => {
    const { method, params } = JSON.parse(body);
    assert.ok(
      [
        'eth_call',
        'eth_getLogs',
        'eth_getTransactionReceipt',
        'eth_blockNumber',
        'eth_chainId',
        'eth_getBalance',
      ].includes(method),
    );
    if (method === 'eth_getTransactionReceipt' && receiptGate) await receiptGate;
    const result = await rpc.request({ method, params });
    return { ok: true, json: async () => ({ result }) };
  };
  const { default: Domains } = await import('../../src/app/names/Domains.jsx');
  const { createRoot } = await import('react-dom/client');
  const root = createRoot(document.querySelector('#root'));
  t.after(() => {
    root.unmount();
    w.close();
  });
  const $ = (sel) => document.querySelector(sel);
  const until = async (check) => {
    const deadline = Date.now() + 8000;
    while (!check()) {
      if (Date.now() > deadline)
        throw Error(
          'Timeout ' +
            check +
            ' ' +
            [
              '#toast',
              '#move-note',
              '#queryResult',
              '#my-status',
              '#zone-editor .z-footer',
              '#zone-editor .warn',
            ]
              .map((k) => $(k)?.textContent?.slice(0, 280))
              .join(' / '),
        );
      await wait(30);
    }
  };
  function edit(sel, text) {
    const el = $(sel);
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, text);
    el.dispatchEvent(new w.Event(el.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
  }
  // Keep the receipt in flight so React cannot batch the pending state with completion.
  async function checkPending(button, status) {
    let release;
    receiptGate = new Promise((resolve) => {
      release = resolve;
    });
    try {
      $(button).click();
      await until(() => $(status + ' .tx-spinner'));
      assert.match($(status).textContent, /已发送/);
      const link = $(status + ' .tx-link');
      assert.match(link.title, /^0x[0-9a-f]{64}$/i);
      assert.equal(new URL(link.href).pathname, '/tx/' + link.title);
      assert.ok(!link.textContent.includes(link.title));
      if (status === '#toast') assert.match(link.textContent, /0x[0-9a-f]{4}…[0-9a-f]{4}/i);
    } finally {
      receiptGate = null;
      release();
    }
    await until(() => !$(status + ' .tx-spinner'));
  }
  root.render(<Domains key="register" personal={false} preset="fresh.loc" />);
  await until(() => $('#registerBtn') && $('#accountInfo') && !$('#my-refresh').disabled);
  assert.equal(calls.includes('eth_requestAccounts'), false);
  assert.equal(sent.length, 0);
  $('#registerBtn').click();
  await until(() => $('#recordLocUrl') && $('[data-watch="fresh.loc"]'));
  assert.ok(calls.includes('wallet_watchAsset'));
  $('[data-watch="fresh.loc"]').click();
  await until(() => $('#toast').textContent.includes('已添加到钱包'));
  // Legacy V1 name for the migration flow below.
  await (await r.registerLoc('lezi', { value: await r.priceOf('lezi') })).wait();
  await (await s.setRecord(1, 'lezi', 'https://example.org/hello')).wait();
  root.render(<Domains key="mine" personal preset="" />);
  await until(() => $('#move')?.open);
  assert.equal($('#move-name').textContent, 'lezi.loc');
  assert.equal(sent.length, 1);
  $('#move-cancel').click();
  await until(() => !$('#move'));
  $('#my-refresh').click();
  await wait(150);
  assert.ok(!$('#move'));
  assert.equal(sent.length, 1);
  $('[data-move="lezi.loc"]').click();
  await until(() => $('#move-next'));
  await checkPending('#move-next', '#move-note');
  await until(() => $('#move-next')?.textContent === '确认转入域名');
  assert.equal(sent.length, 2);
  stale = true;
  $('#move-next').click();
  await until(() => $('#move-note')?.textContent.includes('地址不一致'));
  assert.equal(sent.length, 2);
  stale = false;
  $('#move-next').click();
  await until(() => $('#move-next')?.textContent === '铸造 NFT');
  assert.equal(sent.length, 3);
  assert.equal(sent[2].to, r.target.toLowerCase());
  $('#move-cancel').click();
  root.render(null);
  await until(() => !$('#mine'));
  root.render(<Domains key="reload" personal preset="" />);
  await until(() => $('.resume'));
  assert.equal(sent.length, 3);
  $('[data-move="lezi.loc"]').click();
  await until(() => $('#move-next')?.textContent === '铸造 NFT');
  $('#move-next').click();
  await until(() => !$('#move') && $('[data-manage="lezi.loc"]'));
  assert.equal(sent.length, 4);
  assert.equal(await s.getRecord(1, 'lezi'), 'https://example.org/hello');
  $('[data-manage="lezi.loc"]').click();
  await until(() => $('#recordLocUrl'));
  edit('#recordLocUrl', 'ipns://example.org/index.html');
  await until(() => !$('#recordLocBtn').disabled);
  await checkPending('#recordLocBtn', '#toast');
  await until(
    () =>
      sent.length === 5 && $('#toast').textContent.includes('Web3 主页 已确认') && $('#transferLocTo'),
  );
  const companion = new ethers.Contract(await nft.zone(), artifact.NodeLocZone.abi, alice);
  assert.equal((await companion.zoneFor(1, 'lezi')).route, 'ipns://example.org/index.html');
  assert.equal(await s.getRecord(1, 'lezi'), 'https://example.org/hello');
  $('.manage-more summary').click();
  assert.ok($('.manage-more').open);
  edit('#transferLocTo', bob.address);
  await wait(30);
  $('#transferLocBtn').click();
  await until(() => sent.length === 6 && !$('[data-manage="lezi.loc"]'));
  assert.equal((await nft.inspect(1, 'lezi', bob.address)).holder, bob.address);
  assert.equal(await s.getRecord(1, 'lezi'), '');
  assert.equal((await companion.zoneFor(1, 'lezi')).route, '');
  // Register a fresh name as ERC-721 with no migration transaction.
  root.render(<Domains key="direct" personal preset="direct.loc" />);
  await until(() => $('#registerBtn') && $('#accountInfo'));
  assert.equal($('#registerNFT'), null);
  $('#registerBtn').click();
  await until(() => $('[data-zone="direct.loc"]') && $('#recordLocUrl'));
  assert.equal(sent.length, 7);
  assert.equal((await nft.inspect(1, 'direct', alice.address)).holder, alice.address);
  const z = new ethers.Contract(await nft.zone(), artifact.NodeLocZone.abi, alice);
  $('[data-zone="direct.loc"]').click();
  await until(() => $('#set-primary'));
  assert.equal($('#zone-editor [aria-pressed=true]').textContent, 'Web3');
  await checkPending('#set-primary', '.z-footer');
  await until(() => $('#set-primary')?.textContent === '取消主域名');
  assert.equal(await z.nameOf(alice.address), 'direct.loc');
  assert.equal($('#z-tab-0').getAttribute('aria-selected'), 'true');
  edit('#content-uri', 'ipns://example.org/home');
  $('#z-tab-0').dispatchEvent(new w.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await until(() => !$('#z-panel-1').hidden);
  assert.ok($('#z-panel-0').hidden);
  assert.equal(document.activeElement.id, 'z-tab-1');
  $('#add-record').click();
  await until(() => $('[aria-label="记录值 1"]'));
  edit('[aria-label="记录值 1"]', '1.1.1.1');
  $('#z-tab-2').click();
  await until(() => !$('#z-panel-2').hidden);
  assert.equal($('#zone-wallet').value, alice.address.toLowerCase());
  edit('#zone-wallet', 'invalid');
  await until(() => $('#save-zone').disabled && $('.z-footer .warn')?.textContent.includes('地址'));
  edit('#zone-wallet', bob.address);
  $('#z-tab-0').click();
  await until(() => !$('#z-panel-0').hidden);
  assert.equal($('#content-uri').value, 'ipns://example.org/home');
  await until(() => !$('#save-zone').disabled);
  $('#save-zone').click();
  await until(() => !$('#zone-editor') && sent.length === 9);
  const zone = await z.zoneFor(1, 'direct');
  assert.equal(zone.route, 'ipns://example.org/home');
  assert.equal(zone.records[0].data, '0x01010101');

  // Feed actual Solidity return bytes to the stdlib DNS decoder.
  const raw = await p.call({
    to: z.target,
    data: z.interface.encodeFunctionData('zoneFor', [1, 'direct']),
  });
  const decoded = execFileSync(
    'python3',
    [
      '-c',
      'from zone_records import decode_zone; import sys; print(decode_zone(bytes.fromhex(sys.stdin.read()))[2][0][-1].hex())',
    ],
    { cwd: '../dns', input: raw.slice(2), encoding: 'utf8' },
  );
  assert.equal(decoded.trim(), '01010101');
  const { gatewayProps } = await import('../../src/server/gateway.js');
  const openGateway = async (host) => {
    const res = {
      setHeader(k, v) {
        this[k] = v;
      },
    };
    await gatewayProps({ req: { headers: { host }, method: 'GET' }, res });
    assert.equal(res.statusCode, 302);
    return res.Location;
  };
  assert.equal(await openGateway('direct.nloc.cc'), 'https://dweb.link/ipns/example.org/home');
  const { primaryNames, searchOwner } = await import('../../src/server/identity.js');
  const addr = alice.address.toLowerCase();
  assert.equal(await searchOwner('direct.loc'), addr);
  assert.deepEqual(await primaryNames({ rows: [{ from_addr: addr, to_addr: bob.address }] }), {
    [addr]: 'direct.loc',
  });

  // Check the opt-in IP gateway in the same page, keeping subdomain records.
  await until(() => $('[data-zone="direct.loc"]'));
  $('[data-zone="direct.loc"]').click();
  await until(() => $('#content-uri'));
  assert.equal($('#content-uri').value, 'ipns://example.org/home');
  $('#z-tab-2').click();
  await until(() => !$('#z-panel-2').hidden);
  assert.equal($('#zone-wallet').value, bob.address.toLowerCase());
  $('#z-tab-0').click();
  await until(() => !$('#z-panel-0').hidden);
  $('[data-mode="dns"]').click();
  await until(() => !$('#save-zone').disabled);
  $('#z-tab-1').click();
  await until(() => !$('#z-panel-1').hidden);
  $('#add-record').click();
  await until(() => $('[aria-label="记录值 2"]'));
  edit('[aria-label="主机名 2"]', 'blog');
  edit('[aria-label="记录值 2"]', '8.8.8.8');
  $('#add-record').click();
  await until(() => $('[aria-label="类型 3"]'));
  edit('[aria-label="类型 3"]', 'SRV');
  await until(() => $('[aria-label="类型 3"]').value === 'SRV');
  edit('[aria-label="主机名 3"]', '_app._tcp');
  edit('[aria-label="记录值 3"]', '0 5 80000 api.direct.loc');
  await until(() => $('#save-zone').disabled && $('#zone-editor .warn')?.textContent.includes('65535'));
  assert.equal(sent.length, 9);
  edit('[aria-label="记录值 3"]', '0 5 443 api.direct.loc');
  $('#add-record').click();
  await until(() => $('[aria-label="类型 4"]'));
  edit('[aria-label="类型 4"]', 'wire:29');
  await until(() => $('[aria-label="类型编号 4"]')?.value === '29');
  edit('[aria-label="类型 4"]', 'TYPE');
  await until(() => $('[aria-label="类型编号 4"]'));
  edit('[aria-label="类型编号 4"]', '65401');
  edit('[aria-label="主机名 4"]', '*.lab');
  edit('[aria-label="记录值 4"]', 'deadbeef');
  await until(() => !$('#save-zone').disabled);
  $('#save-zone').click();
  await until(() => !$('#zone-editor') && sent.length === 10);
  const updated = (await z.zoneFor(1, 'direct')).records;
  assert.equal(updated[1].host, 'blog');
  assert.equal(updated[2].kind, 33n);
  assert.equal(updated[3].kind, 65401n);
  assert.equal(updated[3].data, '0xdeadbeef');
  await until(() => $('[data-zone="direct.loc"]'));
  $('[data-zone="direct.loc"]').click();
  await until(() => $('#z-tab-1'));
  $('#z-tab-1').click();
  await until(() => !$('#z-panel-1').hidden && $('[aria-label="类型编号 4"]'));
  assert.equal($('[aria-label="记录值 3"]').value, '0 5 443 api.direct.loc');
  assert.equal($('[aria-label="记录值 4"]').value, '\\# 4 deadbeef');
  $('#zone-editor .z-head button').click();
  // A separate name avoids relying on the 15 s gateway cache.
  await (await nft.registerLocNFT('iproute', { value: await r.priceOf('iproute') })).wait();
  await (await z.setZone(1, 'iproute', 0, [['', 1, 0, 60, '0x01010101']], 'dns')).wait();
  assert.equal(await openGateway('iproute.nloc.cc'), 'http://1.1.1.1/');
  // A normal transfer should also leave the pending state once a receipt arrives.
  edit('#sendTo', bob.address);
  edit('#sendAmount', '0.025');
  await until(() => !$('.send-actions .primary').disabled);
  await checkPending('.send-actions .primary', '#toast');
  assert.match($('#toast').textContent, /转账 0\.025 NLOC 已确认/);
  assert.equal(sent.at(-1).to, bob.address.toLowerCase());
  assert.equal(BigInt(sent.at(-1).value), ethers.parseEther('0.025'));
  $('#disconnectBtn').click();
  await until(() => $('#my-connect'));
  w.dispatchEvent(new w.Event('focus'));
  await wait(160);
  assert.ok(!$('#accountInfo'));
  assert.equal(sent.length, 11);
});
