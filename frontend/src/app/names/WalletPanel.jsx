'use client';
import { Choices, DeepLinks, Diagnostics } from '../../components/Wallets';
import { CHAIN_ID, REGISTRAR, EXPLORER, RESOLVER } from '../../lib/network';
import TransactionStatus from './TransactionStatus';

export function Toast({ toast, close }) {
  return (
    <div id="toast" role="status" aria-live="polite" className={toast?.kind}>
      {toast && (
        <>
          <TransactionStatus kind={toast.kind} hash={toast.hash} showHash>
            {toast.message}
          </TransactionStatus>
          <button className="dismiss" type="button" aria-label="关闭提示" onClick={close}>
            ×
          </button>
        </>
      )}
    </div>
  );
}
export function WalletPanel({ wallet, path }) {
  const { account, options, finished, chain, balance, signerAdmin } = wallet;
  const fallback = !account && finished && !options.length;
  return (
    <div className="column">
      <section className="card" id="wallet-panel" aria-labelledby="wallet-heading">
        <div className="card-label">02 / 钱包</div>
        <h2 id="wallet-heading">{account ? '我的钱包' : '连接钱包'}</h2>
        {!account && <p>优先恢复上次使用的钱包。修改记录时需要持有者签名。</p>}
        {!account ? (
          <Choices {...wallet} onSelect={wallet.connect} />
        ) : (
          <div id="accountBox">
            <div className="status" id="accountInfo" role="status" tabIndex={-1}>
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
