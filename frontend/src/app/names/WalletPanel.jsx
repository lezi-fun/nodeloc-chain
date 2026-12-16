'use client';
import { useState } from 'react';
import { Choices, DeepLinks, Copy, Diagnostics } from '../../components/Wallets';
import { CHAIN_ID, ADDRESS, REGISTRAR, EXPLORER, RESOLVER, ZERO } from '../../lib/network';
import { parseName } from '../../lib/names';

export function Toast({ toast, close }) {
  return (
    <div id="toast" role="status" aria-live="polite" className={toast?.kind}>
      {toast && (
        <>
          {toast.message}
          {toast.hash && (
            <>
              <br />
              <a className="mono" href={EXPLORER + '/tx/' + toast.hash} target="_blank" rel="noopener">
                {toast.hash}
              </a>
            </>
          )}
          <button className="dismiss" type="button" aria-label="关闭提示" onClick={close}>
            ×
          </button>
        </>
      )}
    </div>
  );
}
export function WalletPanel({ wallet, path, toast, close }) {
  const { account, options, finished, chain, balance, admin, oauthAdmin, signerAdmin } = wallet;
  const fallback = !account && finished && !options.length;
  return (
    <div className="column">
      <section className="card" id="wallet-panel" aria-labelledby="wallet-heading">
        <div className="card-label">02 / 钱包</div>
        <h2 id="wallet-heading">连接钱包</h2>
        <p>优先恢复上次使用的钱包。修改记录时需要持有者签名。</p>
        {!account ? (
          <Choices {...wallet} onSelect={wallet.connect} />
        ) : (
          <div id="accountBox">
            <div className="status" id="accountInfo" role="status">
              已连接 <span className="mono">{account}</span>
              {balance != null && (
                <>
                  <br />
                  余额 <b>{balance} NLOC</b>
                </>
              )}
              <br />
              当前网络：
              {chain === CHAIN_ID ? (
                <span className="ok">NodeLoc</span>
              ) : chain ? (
                <span className="warn">不是 NodeLoc（chainId {chain}），操作前请切换</span>
              ) : (
                '检测中…'
              )}
              {signerAdmin && (
                <>
                  <br />
                  <span className="ok">当前钱包是凭证签发方（claimSigner）。</span>
                </>
              )}
            </div>
            <button type="button" id="disconnectBtn" onClick={wallet.disconnect}>
              断开 / 更换钱包
            </button>{' '}
            {chain !== CHAIN_ID && (
              <button id="switchBtn" className="primary" type="button" onClick={wallet.change}>
                切换 / 添加 NodeLoc 网络
              </button>
            )}
          </div>
        )}
        {fallback && <DeepLinks path={path} />}
        <p className="small">
          {admin ? (
            <>
              <span className="ok">管理员已登录（NodeLoc：{oauthAdmin}），管理员区已开启。</span>{' '}
              <button
                type="button"
                onClick={async () => {
                  await fetch('/api/auth/nodeloc/session', { method: 'DELETE' });
                  location.reload();
                }}
              >
                退出管理员
              </button>
            </>
          ) : (
            <a href="/api/auth/nodeloc">管理员登录（NodeLoc）→</a>
          )}
        </p>
        <Toast toast={toast} close={close} />
        {fallback && <Diagnostics />}
      </section>
      <section className="card" aria-labelledby="contracts-heading">
        <h2 id="contracts-heading">合约地址</h2>
        <p className="small">
          注册合约
          <br />
          <a className="mono" id="contractAddr" href={EXPLORER + '/address/' + REGISTRAR}>
            {REGISTRAR}
          </a>
        </p>
        <p className="small">
          解析合约
          <br />
          <a className="mono" id="resolverAddr" href={EXPLORER + '/address/' + RESOLVER}>
            {RESOLVER}
          </a>
        </p>
        <p className="small">
          <a href="/add">添加 NodeLoc 网络 →</a>
        </p>
      </section>
    </div>
  );
}
export function Admin({ wallet, actions, notify }) {
  const [out, setOut] = useState(''),
    [busy, setBusy] = useState(false);
  async function generate(e) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = parseName(form.get('label')),
      claimant = form.get('claimant').trim().toLowerCase();
    if (!name || !ADDRESS.test(claimant) || claimant === ZERO)
      return notify('请检查名字和认领人地址。', 'warn');
    const { label } = name;
    const deadline = Math.floor(Date.now() / 1000) + Number(form.get('days')) * 86400;
    setBusy(true);
    setOut('');
    try {
      const signature = await actions.sign(label, claimant, deadline);
      setOut(
        JSON.stringify({ label, claimant, deadline, signature, contract: REGISTRAR, chainId: CHAIN_ID }),
      );
      notify('凭证已生成（' + label + '.nodeloc → ' + claimant + '），复制后发给对方。', 'ok');
    } catch (err) {
      notify('签发失败：' + err.message, 'warn');
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="card admin help-grid" id="adminCard" aria-labelledby="admin-heading">
      <h2 id="admin-heading">管理员：签发认领凭证</h2>
      <p className="small">
        管理员身份由 NodeLoc 登录绑定；签发凭证仍需连接凭证签发方（claimSigner）钱包签名，链上按签名验证。生成凭证后发给认领人，对方可在此页粘贴凭证完成认领。
      </p>
      {!wallet.signerAdmin && (
        <p className="warn">请先连接 claimSigner 钱包再生成凭证。</p>
      )}
      <form onSubmit={generate}>
        <label className="search-label" htmlFor="adminLabel">
          论坛用户名
        </label>
        <input
          name="label"
          id="adminLabel"
          placeholder="例如 alice"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck="false"
          required
        />
        <label htmlFor="adminClaimant">认领人钱包地址</label>
        <input
          name="claimant"
          id="adminClaimant"
          placeholder="0x…"
          autoComplete="off"
          spellCheck="false"
          required
        />
        <div className="row">
          <div className="admin-days">
            <label htmlFor="adminDays">有效期（天）</label>
            <input
              id="adminDays"
              name="days"
              type="number"
              defaultValue="7"
              min="1"
              max="365"
              required
            />
          </div>
          <button id="adminGenBtn" className="primary" disabled={busy || !wallet.signerAdmin}>
            生成凭证
          </button>
        </div>
        {out && (
          <>
            <textarea id="adminOut" aria-label="已生成的认领凭证" readOnly value={out} />
            <Copy id="adminCopyBtn" value={out}>
              复制凭证
            </Copy>
          </>
        )}
      </form>
    </section>
  );
}
