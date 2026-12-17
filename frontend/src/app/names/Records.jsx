'use client';
import { useEffect, useRef, useState } from 'react';
import Icon from './Icon';
import { Copy } from '../../components/Wallets';
import { gatewayUrl, targetUrl, validHome } from '../../lib/names';
import { units } from '../../lib/format';
import { voucher, domains } from '../../lib/domains';
import { EXPLORER, REGISTRAR, RESOLVER, NFT, ZERO, brief, watchNFT, watchHint } from '../../lib/network';
import { localDate } from './Owned';

function Editor({ item, actions, focus }) {
  const { domain, record, ns, label } = item;
  const [value, setValue] = useState(record || '');
  const input = useRef();
  useEffect(() => {
    if (focus && !document.querySelector('dialog[open]')) {
      input.current.scrollIntoView({ block: 'center' });
      input.current.focus({ preventScroll: true });
    }
  }, [focus]);
  const nativeURI = NFT && /^(ipfs|ipns|ar):\/\//.test(value.trim());
  let hint, target;
  try {
    target = targetUrl(value, domain);
    hint = nativeURI ? '原始 Web3 地址将上链，网关打开 ' + target : '将写入 ' + target;
  } catch (err) {
    hint = value.trim() ? err.message : '粘贴网站地址或 Web3 链接，即可预览最终地址。';
  }
  const key = ns ? 'recordLoc' : 'recordId';
  function save(url) {
    if (url === '' && !confirm('确认清除 ' + domain + ' 的跳转？清除后网关会显示域名状态页。')) return;
    if (record === null && !confirm('未能读取旧地址。确认覆盖 ' + domain + ' 的跳转记录？')) return;
    if (url && nativeURI) {
      actions.submit({
        item,
        method: 'publishContent',
        args: [ns, label, value.trim()],
        description: '设置 ' + domain + ' 的 Web3 主页',
        to: NFT,
      });
      return;
    }
    actions.submit({
      item,
      method: 'setRecord',
      args: [ns, label, url],
      description: (url ? '设置 ' : '清除 ') + domain + ' 跳转',
      to: item.id ? NFT : RESOLVER,
    });
  }
  return (
    <>
      <label className="edit-label" htmlFor={key + 'Url'}>
        设置跳转
      </label>
      <input
        ref={input}
        id={key + 'Url'}
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder="https://example.com 或 ipfs://…"
        spellCheck="false"
        autoComplete="off"
        inputMode="url"
        autoCapitalize="none"
        aria-describedby={key + 'Hint'}
        disabled={actions.pending}
      />
      <div
        className={'small target-hint' + (target ? ' ok' : value.trim() ? ' warn' : '')}
        id={key + 'Hint'}
        role="status"
      >
        {hint}
      </div>
      <div className="edit-actions">
        <button
          className="primary"
          id={key + 'Btn'}
          onClick={() => save(target)}
          disabled={!target || (!nativeURI && target === record) || actions.pending}
        >
          {nativeURI ? '发布 Web3 主页' : '保存跳转'}
        </button>
        {record && (
          <button id={key + 'Clear'} disabled={actions.pending} onClick={() => save('')}>
            清除跳转
          </button>
        )}
      </div>
      <p className="small">
        支持 HTTP(S)、IPFS、IPNS 和 Arweave。保存需支付网络手续费，地址会公开上链。
      </p>
    </>
  );
}

function Record({ item, wallet, actions, move, mine, focus, connect, openZone }) {
  const { domain, holder, record } = item;
  const gateway = gatewayUrl(domain);
  return (
    <div className="record-tools">
      <div className="gateway-url">
        <a href={gateway} target="_blank" rel="noopener noreferrer">
          {gateway.slice(8, -1)} ↗
        </a>
        <Copy value={gateway} data-copy-gateway={gateway}>
          复制网关
        </Copy>
      </div>
      {mine && NFT && (
        <button className="zone-link" data-edit-zone={domain} onClick={() => openZone(item)}>
          <Icon name="settings" />
          解析管理 <span>Web3 / DNS / 收款</span>
          <Icon name="arrow" />
        </button>
      )}
      {item.route ? (
        <p className="small">
          网关当前使用 {item.route === 'dns' ? '根域 IP 跳转' : item.route}。
          {mine ? '如需使用普通网址，请先切换到「主页链接」。' : ''}
        </p>
      ) : item.route === null ? (
        <p className="warn">读取网关模式失败，请刷新后再操作。</p>
      ) : record === null ? (
        <p className="warn">暂时读不到当前跳转，保存会覆盖原记录。</p>
      ) : record && validHome(record) ? (
        <p className="small">
          已指向{' '}
          <a href={record} target="_blank" rel="noopener noreferrer">
            {record}
          </a>
        </p>
      ) : (
        <p className="small">
          {record ? '当前地址格式无效，请更换。' : '尚未设置跳转，访问网关将看到域名状态页。'}
        </p>
      )}
      {item.deposited ? (
        <button className="primary" data-move={domain} onClick={() => move(item)}>
          继续迁移 / 取回域名
        </button>
      ) : mine ? (
        !item.route && item.route !== null && <Editor key={record} {...{ item, actions, focus }} />
      ) : wallet.account ? (
        <p className="warn">请在钱包中切换到持有地址 {brief(holder)} 后设置跳转。</p>
      ) : (
        <button type="button" className="primary" data-connect onClick={connect}>
          连接钱包设置跳转
        </button>
      )}
    </div>
  );
}

function Claim({ item, wallet, actions, notify, manage }) {
  const [text, setText] = useState('');
  const [status, setStatus] = useState(null);
  const [auto, setAuto] = useState(null);
  const { domain, label } = item;
  useEffect(() => {
    fetch('/api/claim/status')
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ enabled: false }));
    // OAuth 回调带回的 voucher：与当前域名/钱包匹配则自动上链认领。
    if (new URLSearchParams(location.search).get('claim') === '1')
      fetch('/api/claim/voucher')
        .then((r) => (r.ok ? r.json() : null))
        .then((v) => v && setAuto(v))
        .catch(() => {});
  }, []);
  async function claim(self) {
    try {
      let args;
      if (self) {
        const deadline = Math.floor(Date.now() / 1000) + 3600;
        args = [label, deadline, await actions.sign(label, wallet.account, deadline)];
      } else args = voucher(text, label, wallet.account);
      if (await actions.submit({ method: 'claimIdentity', args, description: '认领 ' + domain }))
        manage(domain, true);
    } catch (err) {
      notify(err.message, 'warn');
    }
  }
  const autoReady = auto && auto.label === label && wallet.account && auto.claimant === wallet.account;
  const fired = useRef(false);
  useEffect(() => {
    if (!autoReady || fired.current) return;
    fired.current = true;
    (async () => {
      try {
        const ok = await actions.submit({
          method: 'claimIdentity',
          args: [label, BigInt(auto.deadline), auto.signature],
          description: '认领 ' + domain,
        });
        if (ok) {
          await fetch('/api/claim/voucher', { method: 'DELETE' });
          manage(domain, true);
        }
      } catch (err) {
        notify('自动认领失败：' + err.message, 'warn');
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoReady]);
  return (
    <>
      <p className="small">
        身份名免费认领：连接钱包后用 NodeLoc 登录，验证论坛用户名即可自助认领同名 .nodeloc。
      </p>
      {auto && !autoReady && (
        <p className="warn">
          已为 {auto.label}.nodeloc 签发凭证，请连接认领钱包 {auto.claimant} 后自动上链。
        </p>
      )}
      {status?.enabled ? (
        wallet.account ? (
          <a className="btn primary" href={'/api/auth/nodeloc?claim=' + wallet.account}>
            NodeLoc 登录认领 {domain}
          </a>
        ) : (
          <p className="warn">请先在右侧连接钱包，再用 NodeLoc 登录认领。</p>
        )
      ) : (
        <button className="primary" disabled>
          NodeLoc 登录认领（待启用）
        </button>
      )}
      <p className="small">也可以粘贴管理员签发的凭证认领（兼容旧流程）。</p>
      {wallet.signerAdmin && (
        <button
          className="primary"
          id="selfClaimBtn"
          disabled={actions.pending}
          onClick={() => claim(true)}
        >
          自签凭证并认领 {domain}
        </button>
      )}
      <textarea
        id="voucherInput"
        aria-label="认领凭证"
        placeholder="粘贴管理员发给你的凭证（JSON 或 deadline + 签名）"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <button id="claimBtn" disabled={actions.pending} onClick={() => claim(false)}>
        用凭证认领
      </button>
    </>
  );
}
export function Result(props) {
  const { item, wallet, actions, manage, notify } = props;
  const { holder, label, domain, ns, price, expiry, id } = item;
  const [to, setTo] = useState('');
  const mine = holder === wallet.account,
    free = holder === ZERO;
  const tag = mine ? '你持有' : free ? (ns ? '可注册' : '未认领') : ns ? '已注册' : '已认领';
  const fee = price === null ? '—' : units(price, 18, false);
  const result = useRef();
  useEffect(() => {
    if (
      props.focus &&
      !document.querySelector('dialog[open]') &&
      (item.route || item.route === null || item.deposited)
    )
      result.current?.scrollIntoView({ block: 'start' });
  }, [props.focus, item.route, item.deposited]);
  const transfer = ns ? 'transferLoc' : 'transferId';
  async function pay() {
    if (price === null || (free && !NFT)) return;
    const success = await actions.submit({
      item: free ? undefined : item,
      method: free ? 'registerLocNFT' : 'renewLoc',
      args: [label],
      value: price,
      to: free || id ? NFT : REGISTRAR,
      description: (free ? '抢注并铸造 NFT ' : '续费 ') + domain,
    });
    if (success && free) {
      const minted = await domains.lookup(domain, wallet.account).catch(() => null);
      if (minted?.id && !(await watchNFT(wallet.session?.p, minted.id)))
        notify(watchHint(minted.id), 'warn');
      manage(domain, true);
    }
  }
  return (
    <section ref={result} className={'result-card' + (mine ? ' managed' : '')}>
      <h3>
        {domain}
        <span className={'tag ' + (mine ? 'mine' : free ? 'free' : 'taken')}>{tag}</span>
      </h3>
      {free ? (
        ns ? (
          <>
            <div className="status">
              价格 <b>{fee} NLOC</b> / 365 天，注册费进社区金库。
              {expiry > 0 && expiry <= Date.now() / 1000 && (
                <>
                  <br />
                  <span className="warn">上一个持有者已过期，现在可以重新注册。</span>
                </>
              )}
            </div>
            <button
              className="primary"
              id="registerBtn"
              disabled={actions.pending || price === null || !NFT}
              onClick={() => pay()}
            >
              抢注 {domain}（{fee} NLOC）
            </button>
            <p className="small">
              {NFT
                ? '抢注后自动铸造为 NFT：专属合约持有域名，钱包收到 ERC-721，仍需按年续费，铸造需额外 Gas。'
                : 'NFT 注册尚未启用。'}
            </p>
          </>
        ) : (
          <Claim {...props} />
        )
      ) : (
        <>
          <div className="status">
            持有者{' '}
            <span className="mono">
              <a
                href={EXPLORER + '/address/' + holder}
                target="_blank"
                rel="noopener"
                title={holder}
                aria-label={holder}
              >
                {mine ? brief(holder) : holder}
              </a>
            </span>
            <br />
            {ns
              ? '到期 ' + localDate(expiry) + (mine ? '' : '（续费 ' + fee + ' NLOC / 365 天）')
              : '永久有效，不用续费。'}
          </div>
          <Record {...props} mine={mine} />
          {mine && (
            <details className="manage-more">
              <summary>
                {ns ? '续费与转让' : '转让域名'}
                <Icon name="down" />
              </summary>
              <div className="manage-controls">
                {!!ns && (
                  <button
                    className="primary"
                    id="renewBtn"
                    disabled={actions.pending || price === null}
                    onClick={() => pay()}
                  >
                    续费 365 天（{fee} NLOC）
                  </button>
                )}
                <div className="row">
                  <input
                    id={transfer + 'To'}
                    aria-label={ns ? '注册名转让接收地址' : '身份名转让接收地址'}
                    placeholder="转让到地址 0x…"
                    autoComplete="off"
                    spellCheck="false"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                  <button
                    id={transfer + 'Btn'}
                    disabled={actions.pending}
                    onClick={() => actions.transfer(item, to)}
                  >
                    转让
                  </button>
                </div>
              </div>
            </details>
          )}
        </>
      )}
    </section>
  );
}
