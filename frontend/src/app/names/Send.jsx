'use client';
import { useState } from 'react';
import { parseEther } from 'ethers';
import { ADDRESS, ZERO, request, HASH } from '../../lib/network';
import { waitForReceipt } from './useActions';
import { parseName } from '../../lib/names';
import { domains } from '../../lib/domains';
import { boundWallet } from '../../lib/zone';

export async function resolveRecipient(raw) {
  const value = raw.trim().toLowerCase();
  if (ADDRESS.test(value) && value !== ZERO) return { address: value, source: 'address' };
  const parsed = parseName(value);
  if (!parsed || !parsed.explicit) throw Error('请输入钱包地址，或完整域名如 alice.loc。');
  const { holder } = await domains.ownership(parsed.domain, ZERO);
  if (holder === ZERO) throw Error(parsed.domain + ' 尚未注册。');
  let bound = '';
  try {
    const zone = await domains.zone('zoneFor', [parsed.ns, parsed.label]);
    if (zone.holder.toLowerCase() === holder) bound = boundWallet(zone.records);
  } catch {}
  return {
    address: bound || holder,
    source: bound ? 'bound' : 'holder',
    name: parsed.domain,
    holder,
  };
}

export function Send({ wallet, notify }) {
  const [to, setTo] = useState('');
  const [amount, setAmount] = useState('');
  const [resolved, setResolved] = useState(null);
  const [busy, setBusy] = useState(false);
  async function resolve() {
    setBusy(true);
    try {
      const result = { ...(await resolveRecipient(to)), input: to.trim().toLowerCase() };
      setResolved(result);
      notify(
        (result.name ? result.name + ' → ' : '') +
          result.address +
          (result.source === 'bound'
            ? '（绑定钱包）'
            : result.source === 'holder'
              ? '（未绑定，回退持有人）'
              : ''),
        'ok',
      );
      return result;
    } catch (e) {
      setResolved(null);
      notify(e.message, 'err');
      return null;
    } finally {
      setBusy(false);
    }
  }
  async function send() {
    let value;
    try {
      value = parseEther(amount.trim());
      if (value <= 0n) throw Error('金额须大于 0。');
    } catch {
      return notify('请输入正确的 NLOC 金额。', 'err');
    }
    const target = resolved && resolved.input === to.trim().toLowerCase() ? resolved : await resolve();
    if (!target) return;
    if (
      !confirm(
        '确认向 ' +
          (target.name || target.address) +
          ' 转 ' +
          amount +
          ' NLOC？\n实际地址：' +
          target.address,
      )
    )
      return;
    setBusy(true);
    let hash;
    const session = wallet.session;
    try {
      await wallet.ready();
      notify('正在请求钱包确认转账…', 'signing');
      hash = await request(wallet.session.p, 'eth_sendTransaction', [
        { from: wallet.account, to: target.address, value: '0x' + value.toString(16) },
      ]);
      if (!HASH.test(hash)) {
        hash = null;
        throw Error('钱包未返回有效交易哈希。');
      }
      if (wallet.current.current !== session) return;
      notify('已发送 ' + amount + ' NLOC，等待确认。', 'pending', hash);
      await waitForReceipt(hash);
      if (wallet.current.current === session) notify('转账 ' + amount + ' NLOC 已确认。', 'ok', hash);
    } catch (e) {
      if (wallet.current.current === session)
        notify(e.code === 4001 ? '你取消了交易。' : e.message || '转账失败', 'warn', hash);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card" aria-labelledby="send-heading">
      <div className="card-label">03 / 转账</div>
      <h2 id="send-heading">转 NLOC</h2>
      <p className="small">收款人可填钱包地址，或绑定了钱包的域名，如 alice.loc / alice.nodeloc。</p>
      <label className="search-label" htmlFor="sendTo">
        收款人
      </label>
      <input
        id="sendTo"
        value={to}
        onChange={(e) => {
          setTo(e.target.value);
          setResolved(null);
        }}
        placeholder="alice.loc 或 0x…"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck="false"
        style={{ width: '100%' }}
      />
      <label className="search-label" htmlFor="sendAmount">
        金额（NLOC）
      </label>
      <input
        id="sendAmount"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
        placeholder="0.1"
        inputMode="decimal"
        style={{ width: '100%' }}
      />
      {resolved && (
        <p className="small" role="status">
          {resolved.name ? resolved.name + ' → ' : ''}
          <span className="mono">{resolved.address}</span>
          {resolved.source === 'bound'
            ? '（绑定钱包）'
            : resolved.source === 'holder'
              ? '（未绑定，回退持有人）'
              : ''}
        </p>
      )}
      <div className="row send-actions">
        <button type="button" disabled={busy || !to.trim()} onClick={resolve}>
          解析收款人
        </button>
        <button
          type="button"
          className="primary"
          disabled={busy || !to.trim() || !amount.trim()}
          onClick={send}
        >
          {busy ? '处理中…' : '发送'}
        </button>
      </div>
    </section>
  );
}
