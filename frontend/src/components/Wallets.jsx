'use client';
import { useState, useEffect, useRef } from 'react';

export function identify(p) {
  for (const [flag, name] of Object.entries({
    isRabby: 'Rabby',
    isOkxWallet: 'OKX Wallet',
    isOKExWallet: 'OKX Wallet',
    isTrust: 'Trust Wallet',
    isTrustWallet: 'Trust Wallet',
    isTokenPocket: 'TokenPocket',
    isCoinbaseWallet: 'Coinbase Wallet',
    isImToken: 'imToken',
    isBitKeep: 'Bitget Wallet',
    isBitget: 'Bitget Wallet',
    isPhantom: 'Phantom',
    isBraveWallet: 'Brave Wallet',
    isMetaMask: 'MetaMask',
  })) {
    if (p[flag]) return name;
  }
  return '钱包';
}
export function useDiscovery() {
  const [options, setOptions] = useState([]);
  const [finished, setFinished] = useState(false);
  useEffect(() => {
    function add(p, info = {}) {
      if (!p || ![p.request, p.sendAsync, p.send].some((f) => typeof f === 'function')) return;
      const icon = /^data:image\//i.test(info.icon) ? info.icon : undefined;
      setOptions((prev) =>
        prev.some((o) => o.p === p) ? prev : [...prev, { p, name: info.name || identify(p), icon }],
      );
    }
    function announce(e) {
      add(e.detail?.provider, e.detail?.info || {});
    }
    function detect() {
      window.dispatchEvent(new Event('eip6963:requestProvider'));
      const { ethereum, tokenpocket, TPWallet, okxwallet, bitkeep, phantom } = window;
      for (const p of Array.isArray(ethereum?.providers) && ethereum.providers.length
        ? ethereum.providers
        : [ethereum])
        add(p);
      for (const key of [tokenpocket, TPWallet]) add(key?.ethereum, { name: 'TokenPocket' });
      for (const p of [okxwallet, bitkeep?.ethereum, phantom?.ethereum]) add(p);
    }
    window.addEventListener('eip6963:announceProvider', announce);
    window.addEventListener('ethereum#initialized', detect);
    detect();
    const timers = [300, 800, 1500, 3000].map((ms) =>
      setTimeout(() => {
        detect();
        if (ms === 3000) setFinished(true);
      }, ms),
    );
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('eip6963:announceProvider', announce);
      window.removeEventListener('ethereum#initialized', detect);
    };
  }, []);
  return { options, finished };
}

export function Copy({ value, children = '复制', ...props }) {
  const [label, setLabel] = useState(null);
  const timer = useRef();
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copy() {
    let done = false;
    try {
      await navigator.clipboard.writeText(value);
      done = true;
    } catch {
      const el = document.createElement('textarea');
      el.value = value;
      el.style.position = 'fixed';
      document.body.append(el);
      el.select();
      try {
        done = document.execCommand('copy');
      } catch {
      } finally {
        el.remove();
      }
    }
    clearTimeout(timer.current);
    setLabel(done ? '已复制' : '请手动复制');
    timer.current = setTimeout(() => setLabel(null), 1500);
  }
  return (
    <button {...props} type="button" onClick={copy}>
      {label || children}
    </button>
  );
}

export function Choices({ options, finished, onSelect, busy, add = false }) {
  return (
    <div id="wallets" className="wallet-actions">
      {!finished && !options.length && (
        <p id="detecting" role="status">
          正在检测钱包…
        </p>
      )}
      {options.map((o, i) => (
        <button key={i} className={i === 0 ? 'primary' : ''} disabled={busy} onClick={() => onSelect(o)}>
          {o.icon && <img src={o.icon} alt="" />}
          {add ? '一键添加到 ' : '连接 '}
          {o.name}
        </button>
      ))}
    </div>
  );
}

export function DeepLinks({ path, add = false }) {
  const url = location.origin + path;
  const enc = encodeURIComponent(url);
  const links = [
    ['metamask', 'MetaMask', 'https://metamask.app.link/dapp/' + location.host + path],
    ['okx', 'OKX Wallet', 'okx://wallet/dapp/url?dappUrl=' + enc],
    ['trust', 'Trust Wallet', 'https://link.trustwallet.com/open_url?coin_id=60&url=' + enc],
    ['coinbase', 'Coinbase Wallet', 'https://go.cb-w.com/dapp?cb_url=' + enc],
    ['bitget', 'Bitget Wallet', 'https://bkcode.vip?action=DApp&dappName=NodeLoc&url=' + enc],
  ];
  return (
    <div id="deeplinks" className="wallet-links">
      <p>没有检测到钱包。手机用户可在钱包 App 的内置浏览器中打开本页。</p>
      {links.map(([key, name, href]) => (
        <a key={key} id={'dl-' + key} className="btn" href={href}>
          在 {name} 中打开
        </a>
      ))}
      <Copy id="copyLink" value={url}>
        复制本页链接
      </Copy>
      <p>
        其他钱包可复制链接，再到钱包的 DApp 浏览器粘贴打开。
        {!add && 'TokenPocket 请先切换到以太坊 / EVM 钱包。'}
      </p>
    </div>
  );
}
export function Diagnostics() {
  return (
    <details className="diag" id="diag">
      <summary>钱包检测详情</summary>
      <p id="diagText">
        诊断：
        {['ethereum', 'tokenpocket', 'TPWallet', 'okxwallet']
          .map((k) => 'window.' + k + ' ' + (window[k] ? '有' : '无'))
          .join(' · ')}
        。TokenPocket 请先切换到以太坊 / EVM 钱包再刷新。UA: {navigator.userAgent.slice(0, 140)}
      </p>
    </details>
  );
}
