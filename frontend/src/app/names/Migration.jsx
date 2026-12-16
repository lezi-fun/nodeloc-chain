'use client';
import { id } from 'ethers';
import { useState, useEffect, useRef } from 'react';
import { domains } from '../../lib/domains';
import { NFT, REGISTRAR, ZERO, watchNFT, watchHint } from '../../lib/network';
import TransactionStatus from './TransactionStatus';

export function useMigration({ personal, wallet, list, query }) {
  const [open, setOpen] = useState(null);
  const prompted = useRef(new Set());
  const { account, session } = wallet;
  useEffect(() => setOpen(null), [session]);
  useEffect(() => {
    if (!personal || !account || !NFT || list.loading || query || open) return;
    const legacy = list.items.filter((d) => !d.id);
    const item = legacy.find((d) => d.deposited) || legacy.find((d) => d.receiver !== ZERO) || legacy[0];
    if (!item) return;
    const offer = () => {
      const key = 'nloc-offer-' + NFT + '-' + id(account);
      if (document.hidden || prompted.current.has(key)) return;
      try {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');
      } catch {}
      prompted.current.add(key);
      setOpen({ item, session });
    };
    offer();
    document.addEventListener('visibilitychange', offer);
    return () => document.removeEventListener('visibilitychange', offer);
  }, [account, session, list, personal, query, open]);
  return {
    item: open?.session === session ? open.item : null,
    move: (item) => setOpen(item ? { item, session } : null),
  };
}
export function Migration({ item, move, actions, wallet, notify }) {
  const dialog = useRef();
  const [note, setNote] = useState(null);
  const { account } = wallet;
  const { domain, ns, label, receiver, id, deposited } = item;
  const step = id ? 4 : deposited ? 3 : receiver === ZERO ? 1 : 2;
  const action = ['', '创建专属接收合约', '确认转入域名', '铸造 NFT', '销毁并转回'][step];
  const show = (text, kind, hash) => {
    if (dialog.current?.open) setNote({ text, kind, hash });
    else notify(text, kind, hash);
  };
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  async function send(recover = false) {
    const transfer = step === 2;
    const method = recover
      ? 'recover'
      : ['', 'prepare', ns ? 'transferLoc' : 'transferIdentity', 'finalize', 'unwrap'][step];
    const active = () => !!dialog.current?.open;
    const success = await actions.submit({
      method,
      item,
      description: recover ? '取回旧域名' : action,
      args: transfer ? [label, receiver] : step === 4 ? [id] : [ns, label],
      to: transfer ? REGISTRAR : NFT,
      report: show,
      stillOpen: active,
    });
    if (!success || !active()) return;
    if (step >= 3) {
      move(null);
      notify(domain + ' · 交易已确认。', 'ok');
      if (step === 3 && !recover) {
        const minted = await domains.lookup(domain, account).catch(() => null);
        if (minted?.id && !(await watchNFT(wallet.session?.p, minted.id)))
          notify(watchHint(minted.id), 'warn');
      }
      return;
    }
    try {
      const next = await domains.lookup(domain, account);
      if (!active()) return;
      if (step === 1 ? next.receiver === ZERO : !next.deposited) throw Error();
      setNote(null);
      move(next);
    } catch {
      show('交易已确认，链上状态更新中。请关闭后刷新域名再继续。');
    }
  }
  return (
    <dialog
      ref={dialog}
      id="move"
      aria-labelledby="move-heading"
      aria-describedby="move-warning"
      onCancel={() => move(null)}
    >
      <div className="eyebrow" id="move-name">
        {domain}
      </div>
      <h2 id="move-heading">
        {step === 4 ? '转回普通域名？' : step === 1 ? '将旧域名迁移为 NFT？' : '继续迁移域名'}
      </h2>
      <p id="move-warning">
        {step === 4
          ? '此操作会销毁 NFT，清除跳转、DNS 和主域名，把旧域名交回当前钱包。到期时间不变。'
          : '迁移可选，每步需在钱包确认并支付网络手续费。转入后跳转暂时失效，铸造时恢复你设置的链接。转让 NFT 会同时转让域名并清除跳转、DNS 和主域名。' +
            (ns
              ? '迁移不延长有效期，' + (step === 3 ? '请在到期前铸造或取回。' : '临近到期请先续费。')
              : '')}
      </p>
      <ol id="move-steps" hidden={step === 4}>
        {[
          '01　为这个域名创建专属接收合约',
          '02　向专属合约转入旧域名',
          '03　铸造 ERC-721 到当前钱包',
        ].map((line, i) => (
          <li key={i} aria-current={i + 1 === step ? 'step' : undefined}>
            {line}
          </li>
        ))}
      </ol>
      <p className="mono" style={{ whiteSpace: 'pre-line' }} id="move-address">
        {'当前账户 ' + account + '\nNFT 合约 ' + NFT + (step === 1 ? '' : '\n专属接收合约 ' + receiver)}
      </p>
      <p role="status" id="move-note" className={note?.kind || 'warn'}>
        <TransactionStatus kind={note?.kind} hash={note?.hash}>
          {note?.text ??
            (step === 3
              ? '旧域名已转入。铸造前仍可取回。'
              : step === 2
                ? '请核对接收地址。不要把域名直接转给 NFT 合约。'
                : '')}
        </TransactionStatus>
      </p>
      <div className="dialog-actions">
        <button id="move-cancel" type="button" autoFocus onClick={() => move(null)}>
          {step === 1 ? '暂不迁移' : '关闭'}
        </button>
        {step === 3 && (
          <button id="move-back" type="button" disabled={actions.pending} onClick={() => send(true)}>
            取回旧域名
          </button>
        )}
        <button
          id="move-next"
          type="button"
          className="primary"
          disabled={actions.pending}
          onClick={() => send()}
        >
          {action}
        </button>
      </div>
    </dialog>
  );
}
