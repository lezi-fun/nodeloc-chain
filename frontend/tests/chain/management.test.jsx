// Render the React client against local, real contracts. Never use an injected external wallet.
import { test } from 'node:test';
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
      assert.equal(method, 'eth_sendTransaction');
      assert.equal(params[0].from, alice.address.toLowerCase());
      const tx = await alice.sendTransaction(params[0]);
      sent.push(params[0]);
      await tx.wait();
      return tx.hash;
    },
  };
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
            ['#toast', '#move-note', '#queryResult', '#my-status']
              .map((k) => $(k)?.textContent?.slice(0, 280))
              .join(' / '),
        );
      await wait(30);
    }
  };
  function edit(sel, text) {
    const el = $(sel);
    Object.getOwnPropertyDescriptor(w.HTMLInputElement.prototype, 'value').set.call(el, text);
    el.dispatchEvent(new w.Event('input', { bubbles: true }));
  }
  root.render(<Domains key="register" personal={false} preset="lezi.loc" />);
  await until(() => $('#registerBtn') && $('#accountInfo') && !$('#my-refresh').disabled);
  assert.equal(calls.includes('eth_requestAccounts'), false);
  assert.equal(sent.length, 0);
  $('#registerBtn').click();
  await until(() => $('#recordLocUrl') && $('[data-manage="lezi.loc"]'));
  assert.equal(document.activeElement.id, 'recordLocUrl');
  edit('#recordLocUrl', 'https://example.org/hello');
  await until(() => !$('#recordLocBtn').disabled);
  $('#recordLocBtn').click();
  await until(() => $('#recordLocClear') && $('#toast').textContent.includes('已确认'));
  assert.equal(await s.getRecord(1, 'lezi'), 'https://example.org/hello');
  root.render(<Domains key="mine" personal preset="" />);
  await until(() => $('#move')?.open);
  assert.equal($('#move-name').textContent, 'lezi.loc');
  assert.equal(sent.length, 2);
  $('#move-cancel').click();
  await until(() => !$('#move'));
  $('#my-refresh').click();
  await wait(150);
  assert.ok(!$('#move'));
  assert.equal(sent.length, 2);
  $('[data-move="lezi.loc"]').click();
  await until(() => $('#move-next'));
  $('#move-next').click();
  await until(() => $('#move-next')?.textContent === '确认转入域名');
  assert.equal(sent.length, 3);
  stale = true;
  $('#move-next').click();
  await until(() => $('#move-note')?.textContent.includes('地址不一致'));
  assert.equal(sent.length, 3);
  stale = false;
  $('#move-next').click();
  await until(() => $('#move-next')?.textContent === '铸造 NFT');
  assert.equal(sent.length, 4);
  assert.equal(sent[3].to, r.target.toLowerCase());
  $('#move-cancel').click();
  root.render(null);
  await until(() => !$('#mine'));
  root.render(<Domains key="reload" personal preset="" />);
  await until(() => $('.resume'));
  assert.equal(sent.length, 4);
  $('[data-move="lezi.loc"]').click();
  await until(() => $('#move-next')?.textContent === '铸造 NFT');
  $('#move-next').click();
  await until(() => !$('#move') && $('#my-list').textContent.includes('ERC-721'));
  assert.equal(sent.length, 5);
  assert.equal(await s.getRecord(1, 'lezi'), 'https://example.org/hello');
  $('[data-manage="lezi.loc"]').click();
  await until(() => $('#recordLocUrl'));
  edit('#recordLocUrl', 'ipns://example.org/index.html');
  await until(() => !$('#recordLocBtn').disabled);
  $('#recordLocBtn').click();
  await until(
    () => sent.length === 6 && $('#toast').textContent.includes('跳转 已确认') && $('#recordLocUrl'),
  );
  assert.equal(await s.getRecord(1, 'lezi'), 'https://dweb.link/ipns/example.org/index.html');
  edit('#transferLocTo', bob.address);
  await wait(30);
  $('#transferLocBtn').click();
  await until(() => sent.length === 7 && !$('#my-list').children.length);
  assert.equal((await nft.inspect(1, 'lezi', bob.address)).holder, bob.address);
  assert.equal(await s.getRecord(1, 'lezi'), '');
  $('#disconnectBtn').click();
  await until(() => $('#my-connect'));
  w.dispatchEvent(new w.Event('focus'));
  await wait(160);
  assert.ok(!$('#accountInfo'));
  assert.equal(sent.length, 7);
});
