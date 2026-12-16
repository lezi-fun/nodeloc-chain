'use client';
import { useEffect, useState } from 'react';
import { Interface } from 'ethers';
import { REGISTRAR, CHAIN, request, switchNetwork } from '../../lib/network';

const abi = new Interface([
  'function owner() view returns(address)',
  'function claimSigner() view returns(address)',
  'function setClaimSigner(address)',
]);

export default function Switch() {
  const [status, setStatus] = useState(null);
  const [account, setAccount] = useState(null);
  const [owner, setOwner] = useState(null);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);

  async function load() {
    const s = await fetch('/api/claim/status').then((r) => r.json()).catch(() => null);
    setStatus(s);
    const o = await fetch('https://rpc.nloc.cc', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'eth_call',
        params: [{ to: REGISTRAR, data: abi.encodeFunctionData('owner') }, 'latest'],
      }),
    })
      .then((r) => r.json())
      .then((d) => abi.decodeFunctionResult('owner', d.result)[0].toLowerCase())
      .catch(() => null);
    setOwner(o);
  }
  useEffect(() => {
    load();
  }, []);

  async function connect() {
    const p = window.ethereum;
    if (!p) return setMsg('没检测到钱包，请在钱包内置浏览器打开本页。');
    try {
      const accounts = await request(p, 'eth_requestAccounts');
      await switchNetwork(p);
      setAccount(accounts[0].toLowerCase());
    } catch (e) {
      setMsg('连接失败：' + e.message);
    }
  }
  async function submit() {
    setBusy(true);
    try {
      const hash = await request(window.ethereum, 'eth_sendTransaction', [
        {
          from: account,
          to: REGISTRAR,
          data: abi.encodeFunctionData('setClaimSigner', [status.signer]),
        },
      ]);
      setMsg('已提交切换交易 ' + hash + '，等约 12 秒出块后刷新本页确认。');
      setTimeout(load, 15000);
    } catch (e) {
      setMsg(e.code === 4001 ? '你取消了交易。' : '提交失败：' + e.message);
    } finally {
      setBusy(false);
    }
  }

  if (!status) return <p>读取状态中…</p>;
  if (!status.configured) return <p className="warn">后端热签名钱包未配置。</p>;
  return (
    <>
      <p className="small">
        链上当前 claimSigner：<span className="mono">{status.current || '读取失败'}</span>
        <br />
        后端热签名钱包：<span className="mono">{status.signer}</span>
        <br />
        合约 owner：<span className="mono">{owner || '读取中…'}</span>
      </p>
      {status.enabled ? (
        <p className="ok">✅ 已切换，自助认领已启用。用户在域名页连接钱包后点「NodeLoc 登录认领」即可。</p>
      ) : (
        <>
          <p className="small">
            切换后：旧的手动 voucher 全部失效；管理员手动发凭证改为后端自动签发，用户通过 NodeLoc
            登录自助认领。热钱包只做链下签名，不需要余额。
          </p>
          {!account ? (
            <button className="primary" onClick={connect}>
              连接 owner 钱包
            </button>
          ) : account !== owner ? (
            <p className="warn">
              当前钱包 <span className="mono">{account}</span> 不是合约 owner，请切换到 owner
              钱包后刷新。
            </p>
          ) : (
            <button className="primary" disabled={busy} onClick={submit}>
              确认切换 claimSigner 到热钱包
            </button>
          )}
        </>
      )}
      {msg && <p className="small">{msg}</p>}
      <p className="small">网络参数参考：{CHAIN.chainName}（chainId {CHAIN.chainId}）</p>
    </>
  );
}
