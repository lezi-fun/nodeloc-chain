'use client';
import { useState, useEffect } from 'react';
import { useDiscovery, Choices, DeepLinks, Diagnostics } from '../../components/Wallets';
import { CHAIN, CHAIN_ID, request } from '../../lib/network';

export default function AddNetwork() {
  const wallets = useDiscovery();
  const first = wallets.options[0];
  const [busy, setBusy] = useState(false);
  const [result, set] = useState(null);
  const fallback = wallets.finished && !first;
  useEffect(() => {
    if (!first) return;
    let active = true;
    (async () => {
      if (
        (await request(first.p, 'eth_accounts'))?.length &&
        Number(await request(first.p, 'eth_chainId')) === CHAIN_ID &&
        active
      )
        set((prev) => prev || ['ok', first.name + ' 已连接且当前就是 NodeLoc 网络，无需重复添加。']);
    })().catch(() => {});
    return () => {
      active = false;
    };
  }, [first]);
  async function add({ p, name }) {
    setBusy(true);
    set(['', '正在请求 ' + name + ' 添加网络，请在钱包弹窗里确认…']);
    try {
      await request(p, 'wallet_addEthereumChain', [CHAIN]);
      set(['ok', 'NodeLoc 网络已添加到 ' + name + '，正在切换…']);
      try {
        await request(p, 'wallet_switchEthereumChain', [{ chainId: CHAIN.chainId }]);
        set(['ok', '已添加并切换到 NodeLoc 网络，现在能看到 NLOC 余额了。']);
      } catch {
        set(['ok', 'NodeLoc 网络已添加。如果没有自动切换，在 ' + name + ' 里手动选 NodeLoc 网络。']);
      }
    } catch (err) {
      set(
        err.code === 4001
          ? ['warn', '你取消了添加。再点一次按钮，并在 ' + name + ' 弹窗里点确认。']
          : ['err', '添加失败：' + err.message + '。可以按下面表格在钱包里手动添加，或换个钱包重试。'],
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card" aria-labelledby="wallet-heading">
      <div className="card-label">01 / 一键添加</div>
      <h2 id="wallet-heading">选择钱包</h2>
      <p>在你信任的 EVM 钱包里检查网络参数，再确认添加。</p>
      <Choices {...wallets} onSelect={add} busy={busy} add />
      {fallback && <DeepLinks path="/add" add />}
      <div id="result" role="status" aria-live="polite" className={result?.[0]}>
        {result?.[1]}
      </div>
      {fallback && <Diagnostics />}
      <noscript>
        <p className="notice">一键添加需要 JavaScript。你仍可使用本页提供的手动参数。</p>
      </noscript>
    </section>
  );
}
