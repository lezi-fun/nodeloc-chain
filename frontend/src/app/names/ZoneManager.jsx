'use client';
import { useState, useEffect, useRef } from 'react';
import { domains } from '../../lib/domains';
import { decodeRows, encodeRows, gatewayTarget, splitWalletRows, walletRow } from '../../lib/zone';
import { ADDRESS, ZERO, brief } from '../../lib/network';
import { groups, samples, hints, wireTypes } from '../../lib/rdata';
import { gatewayUrl } from '../../lib/names';
import TransactionStatus from './TransactionStatus';

import Icon from './Icon';
const panels = ['网关主页', 'DNS 记录', '收款钱包'];
const formats = [
  ['web3', 'Web3'],
  ['dns', '跟随 DNS'],
  ['url', '主页链接'],
];
const blank = () => ({ type: 'A', host: '@', value: '', ttl: '60', priority: '10' });

function Row({ row, index, change, remove }) {
  const update = (field) => (e) => change({ ...row, [field]: e.target.value });
  const custom = row.type === 'TYPE';
  const knownWire = custom && Object.hasOwn(wireTypes, row.code);
  const example = samples[row.type];
  function choose(value) {
    const next = { ...blank(), host: row.host, ttl: row.ttl };
    if (value.startsWith('wire:')) change({ ...next, type: 'TYPE', code: value.slice(5) });
    else change({ ...next, type: value });
  }
  const hint = hints[row.type];
  const multiline = custom || ['TXT', 'SPF'].includes(row.type) || example.length > 25 || !!row.raw;
  const Value = multiline ? 'textarea' : 'input';
  return (
    <div className="z-row">
      <label>
        主机名
        <input
          aria-label={'主机名 ' + index}
          value={row.host}
          onChange={update('host')}
          placeholder="@ 或 blog"
          spellCheck="false"
        />
      </label>
      <label>
        类型
        <select
          aria-label={'类型 ' + index}
          value={knownWire ? 'wire:' + row.code : row.type}
          onChange={(e) => choose(e.target.value)}
        >
          {Object.entries(groups).map(([title, types]) => (
            <optgroup key={title} label={title}>
              {types.map((k) => (
                <option value={k} key={k}>
                  {k === 'TYPE' ? '自定义 TYPE' : k}
                </option>
              ))}
            </optgroup>
          ))}
          <optgroup label="其他记录 · 原始 RDATA">
            {Object.entries(wireTypes).map(([code, name]) => (
              <option key={code} value={'wire:' + code}>
                {name} · {code}
              </option>
            ))}
          </optgroup>
        </select>
      </label>
      <label className="z-data">
        记录值
        <Value
          aria-label={'记录值 ' + index}
          aria-describedby={'rr-help-' + index}
          rows={multiline ? 2 : undefined}
          autoCapitalize="none"
          value={row.value}
          onChange={update('value')}
          placeholder={knownWire ? '无压缩的十六进制 RDATA' : example}
          spellCheck="false"
        />
      </label>
      <div className="z-nums">
        {custom && (
          <label>
            编号
            <input
              aria-label={'类型编号 ' + index}
              type="text"
              list="zone-types"
              inputMode="numeric"
              placeholder="65400"
              value={row.code || ''}
              onChange={update('code')}
            />
          </label>
        )}
        {row.type === 'MX' && (
          <label>
            优先级
            <input
              type="number"
              min="0"
              max="65535"
              value={row.priority}
              onChange={update('priority')}
            />
          </label>
        )}
        <label>
          TTL 秒
          <input
            aria-label={'TTL ' + index}
            type="number"
            min="30"
            max="300"
            value={row.ttl}
            onChange={update('ttl')}
          />
        </label>
      </div>
      <button className="z-remove" type="button" onClick={remove} aria-label={'删除第 ' + index + ' 条'}>
        删除
      </button>
      <div className="z-help" id={'rr-help-' + index}>
        {row.raw ? (
          <span className="warn">链上值使用非标准格式，原始数据会保留。编辑时请按标准格式替换。</span>
        ) : (
          <>
            {knownWire && <b>{wireTypes[row.code]} · </b>}
            {hint && <span>{hint}</span>}
            {!knownWire && !['A', 'AAAA', 'TXT', 'CNAME'].includes(row.type) && (
              <code>示例　{example}</code>
            )}
          </>
        )}
      </div>
    </div>
  );
}
export default function ZoneManager({ item, actions, wallet, notify, close }) {
  const dialog = useRef(null);
  const [panel, setPanel] = useState(0);
  const [closing, setClosing] = useState(false);
  const body = useRef(null);
  function selectPanel(next) {
    if (next !== panel) setNote((old) => (old?.kind === 'ok' ? null : old));
    setPanel(next);
    if (body.current) body.current.scrollTop = 0;
  }
  function navigate(e, index) {
    const next = {
      ArrowRight: (index + 1) % panels.length,
      ArrowLeft: (index + panels.length - 1) % panels.length,
      Home: 0,
      End: panels.length - 1,
    }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    selectPanel(next);
    e.currentTarget.parentElement.children[next].focus();
  }
  const { label, domain, ns, id, record } = item;
  const [state, setState] = useState(null);
  const [rows, setRows] = useState([]);
  const [mode, setMode] = useState('web3');
  const [uri, setURI] = useState('');
  const [walletAddr, setWalletAddr] = useState('');
  const [note, setNote] = useState(null);
  const [retry, setRetry] = useState(0);
  const [error, setError] = useState('');
  const { account } = wallet;
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let active = true;
    setError('');
    setState(null);
    setNote(null);
    Promise.all([
      domains.zone('zoneFor', [ns, label]),
      domains.zone('nameOf', [account]),
      domains.zoneAddress(),
    ])
      .then(([z, primary, address]) => {
        if (!active) return;
        if (z.holder.toLowerCase() !== account) throw Error('域名持有人已变化，请关闭并刷新。');
        const split = splitWalletRows(decodeRows(z.records));
        const initial = split.rows;
        setWalletAddr(split.wallet || account);
        const raw = z.route && z.route !== 'dns' ? z.route : '';
        setURI(raw);
        setRows(initial);
        setMode(raw ? 'web3' : z.route === 'dns' ? 'dns' : record || z.revision ? 'url' : 'web3');
        setState({
          address,
          revision: z.revision,
          primary,
          initial,
          initialWallet: split.wallet,
          route: z.route,
          expires: Number(z.expires),
        });
      })
      .catch((e) => {
        if (active) setError('读取失败。' + e.message);
      });
    return () => {
      active = false;
    };
  }, [account, label, ns, record, retry]);
  const active = () => !!dialog.current?.open && !dialog.current.dataset.closing;
  function report(text, kind, hash) {
    if (active()) setNote({ text, kind, hash });
    else notify(text, kind, hash);
  }
  const route = mode === 'dns' ? 'dns' : mode === 'web3' ? uri.trim() : '';
  let encoded, preview, issue;
  try {
    const bound = walletAddr.trim().toLowerCase();
    if (bound && (!ADDRESS.test(bound) || bound === ZERO)) throw Error('绑定钱包地址格式不对，请检查。');
    encoded = encodeRows(bound ? [...rows, walletRow(bound)] : rows, domain);
    if (mode === 'web3' && !route && state?.route)
      throw Error('请填写 Web3 内容地址，或切换到主页链接。');
    preview = route ? gatewayTarget(route, encoded, domain) : record || '域名状态页';
  } catch (e) {
    issue = e.message;
  }
  const isPrimary = state?.primary === domain;
  const walletChanged = state && walletAddr.trim().toLowerCase() !== state.initialWallet;
  const limit = walletAddr.trim() ? 23 : 24;
  const contentChanged =
    state && (state.route !== route || JSON.stringify(rows) !== JSON.stringify(state.initial));
  const changed = contentChanged || walletChanged;
  // The suggested receiving address is prefilled, even on the first visit.
  const edited =
    contentChanged ||
    (walletChanged && walletAddr.trim().toLowerCase() !== (state.initialWallet || account));
  const pending = actions.pending;
  function dismiss() {
    if (closing) return;
    if (
      window.matchMedia?.('(prefers-reduced-motion: no-preference)').matches &&
      dialog.current?.animate
    ) {
      setClosing(true);
      dialog.current
        .animate(
          [
            { opacity: 1, transform: 'translateY(0)' },
            { opacity: 0, transform: 'translateY(16px)' },
          ],
          { duration: 160, easing: 'ease-in', fill: 'forwards' },
        )
        .finished.then(close, () => {});
    } else close();
  }
  function leave() {
    if (edited && !pending && !confirm('放弃尚未保存的修改？')) return;
    dismiss();
  }
  async function send(primary = false) {
    const method = primary ? (isPrimary ? 'clearPrimary' : 'setPrimary') : 'setZone';
    const args = primary ? (isPrimary ? [] : [ns, label]) : [ns, label, state.revision, encoded, route];
    const description = primary
      ? (isPrimary ? '取消主域名 ' : '设置主域名 ') + domain
      : '更新 ' + domain + ' 的 DNS 和网关';
    const success = await actions.submit({
      item,
      method,
      args,
      description,
      to: state.address,
      report,
      stillOpen: active,
    });
    if (!success || !active()) return;
    if (primary) setState((prev) => ({ ...prev, primary: isPrimary ? '' : domain }));
    else {
      dismiss();
      notify(domain + ' 已保存，网关约 15 秒更新。DNS 还需等待缓存到期。', 'ok');
    }
  }
  return (
    <dialog
      id="zone-editor"
      ref={dialog}
      data-closing={closing || undefined}
      inert={closing}
      aria-labelledby="zone-title"
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <div className="z-head">
        <div>
          <div className="eyebrow">DOMAIN / {id ? 'ERC-721 · #' + id : 'V1'}</div>
          <h2 id="zone-title">{domain}</h2>
        </div>
        <button type="button" aria-label="关闭解析管理" onClick={leave}>
          <Icon name="close" />
        </button>
      </div>
      {error ? (
        <p className="warn z-loading">
          {error} <button onClick={() => setRetry((n) => n + 1)}>重试</button>
        </p>
      ) : !state ? (
        <p className="z-loading" role="status">
          <span className="tx-spinner" aria-hidden="true" />
          正在读取链上配置…
        </p>
      ) : (
        <>
          <div className="z-tabs" role="tablist" aria-label="解析设置" style={{ '--tab': panel }}>
            {panels.map((name, i) => (
              <button
                type="button"
                role="tab"
                key={name}
                id={'z-tab-' + i}
                aria-selected={panel === i}
                aria-controls={'z-panel-' + i}
                tabIndex={panel === i ? 0 : -1}
                onKeyDown={(e) => navigate(e, i)}
                onClick={() => selectPanel(i)}
              >
                {name}
              </button>
            ))}
          </div>
          <div className="z-body" ref={body}>
            <fieldset disabled={pending}>
              <div role="tabpanel" id="z-panel-0" aria-labelledby="z-tab-0" hidden={panel !== 0}>
                <section className="z-primary">
                  <div>
                    <strong>{isPrimary ? '当前主域名' : '钱包主域名'}</strong>
                    <p className="small">
                      {state.primary ? '已选 ' + state.primary : '在浏览器中作为钱包名称显示'}
                    </p>
                  </div>
                  <button type="button" id="set-primary" onClick={() => send(true)}>
                    <Icon name="star" />
                    {isPrimary ? '取消主域名' : '设为主域名'}
                  </button>
                </section>
                <div className="z-title">
                  <h3>网关访问方式</h3>
                  <a href={gatewayUrl(domain)} target="_blank" rel="noreferrer">
                    访问当前网关 ↗
                  </a>
                </div>
                <div className="z-modes">
                  {formats.map(([key, name]) => (
                    <button
                      key={key}
                      type="button"
                      data-mode={key}
                      aria-pressed={key === mode}
                      onClick={() => setMode(key)}
                    >
                      <Icon name={key === 'web3' ? 'globe' : key === 'url' ? 'link' : 'dns'} />
                      {name}
                    </button>
                  ))}
                </div>
                <div key={mode} className="mode-content">
                  {mode === 'web3' ? (
                    <>
                      <label htmlFor="content-uri">Web3 内容地址</label>
                      <input
                        id="content-uri"
                        placeholder="ipfs://…、ipns://… 或 ar://…"
                        spellCheck="false"
                        value={uri}
                        onChange={(e) => setURI(e.target.value)}
                      />
                      <p className="small">
                        网关通过 HTTPS 打开，原始内容地址会公开上链。
                        {!route && !state.route ? '留空会保留原主页设置。' : ''}
                      </p>
                    </>
                  ) : mode === 'dns' ? (
                    <p className="small">
                      网关将以 HTTP 跳到 @ 的首个公网 IPv4，找不到时使用公网 IPv6。请确认服务器支持直接用
                      IP 访问，浏览器地址会改变。
                    </p>
                  ) : (
                    <p className="small">使用原有主页链接。保存此模式后，可在域名管理页编辑网址。</p>
                  )}
                </div>
                <div className="z-preview" aria-live="polite">
                  <span>网关预览</span>
                  <span className="ok">{preview || '—'}</span>
                </div>
              </div>
              <div role="tabpanel" id="z-panel-1" aria-labelledby="z-tab-1" hidden={panel !== 1}>
                <div className="z-title">
                  <h3>
                    DNS 与子域名{' '}
                    <small>
                      {rows.length} / {limit}
                    </small>
                  </h3>
                  <button
                    type="button"
                    id="add-record"
                    disabled={rows.length >= limit}
                    onClick={() => setRows([...rows, blank()])}
                  >
                    ＋ 添加记录
                  </button>
                </div>
                <details className="z-guide">
                  <summary>
                    主机名与 TTL 说明 <Icon name="down" />
                  </summary>
                  <p className="small">
                    @ 表示根域，blog 对应 blog.{domain}，* 匹配未设置的子域。TTL 为 30–300 秒。通过
                    NodeLoc DNS 直连时，地址记录优先于网关。
                    {walletAddr.trim() && '收款钱包占用一条 TXT 记录。'}
                  </p>
                </details>
                <datalist id="zone-types">
                  {Object.entries(wireTypes).map(([code, name]) => (
                    <option key={code} value={code} label={name} />
                  ))}
                </datalist>
                {!rows.length && (
                  <div className="z-empty">
                    <Icon name="dns" />
                    暂无自定义记录。添加记录即可配置子域名。
                  </div>
                )}
                {rows.map((r, i) => (
                  <Row
                    key={i}
                    index={i + 1}
                    row={r}
                    change={(value) => setRows(rows.map((x, j) => (i === j ? value : x)))}
                    remove={() => setRows(rows.filter((_, j) => i !== j))}
                  />
                ))}
              </div>
              <div role="tabpanel" id="z-panel-2" aria-labelledby="z-tab-2" hidden={panel !== 2}>
                <div className="z-title">
                  <h3>绑定收款钱包</h3>
                  <button type="button" onClick={() => setWalletAddr(account)}>
                    使用当前钱包
                  </button>
                </div>
                <p className="small">
                  别人向 {domain} 转账时，将解析到以下地址。清空后使用域名持有人的地址。
                </p>
                <label className="search-label" htmlFor="zone-wallet">
                  收款地址
                </label>
                <textarea
                  id="zone-wallet"
                  aria-label="绑定收款钱包地址"
                  className="mono"
                  rows="2"
                  value={walletAddr}
                  onChange={(e) => setWalletAddr(e.target.value)}
                  placeholder="未绑定，使用持有人地址"
                  spellCheck="false"
                  autoCapitalize="none"
                />
                <p className="small">保存时会将此地址作为 _wallet TXT 记录公开上链。请核对完整地址。</p>
              </div>
              {!id && ns === 1 && (
                <p className="small">
                  普通域名续费后，须在原到期日前重新保存 DNS 和主域名，才能延长配置的有效期。
                </p>
              )}
            </fieldset>
          </div>
          <div className="z-footer">
            <div role="status" aria-live="polite" className={note?.kind || 'small'}>
              {note && (
                <TransactionStatus kind={note.kind} hash={note.hash}>
                  {note.text}
                </TransactionStatus>
              )}
              {!pending &&
                (issue ? (
                  <div className="warn">{issue}</div>
                ) : (
                  <div className="z-cost">
                    {walletChanged && (
                      <button type="button" onClick={() => selectPanel(2)}>
                        {walletAddr.trim() ? '同时绑定 ' + brief(walletAddr.trim()) : '同时解除收款绑定'}
                      </button>
                    )}
                    公开上链，需支付网络费
                  </div>
                ))}
            </div>
            <button
              type="button"
              id="save-zone"
              className="primary"
              disabled={
                pending || !!issue || (!changed && (!state.expires || state.expires >= item.expiry))
              }
              onClick={() => send()}
            >
              {pending ? '等待交易确认' : '保存解析'}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
