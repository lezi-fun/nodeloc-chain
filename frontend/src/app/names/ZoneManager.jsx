'use client';
import { useState, useEffect, useRef } from 'react';
import { domains } from '../../lib/domains';
import { decodeRows, encodeRows, kinds, gatewayTarget } from '../../lib/zone';
import { gatewayUrl } from '../../lib/names';
import { EXPLORER } from '../../lib/network';

const samples = {
  A: 'IPv4 地址',
  AAAA: 'IPv6 地址',
  CNAME: 'cdn.example.com',
  TXT: '验证文本',
  MX: 'mail.example.com',
};
const formats = [
  ['web3', 'Web3'],
  ['dns', '跟随 DNS'],
  ['url', '主页链接'],
];
const blank = () => ({ type: 'A', host: '@', value: '', ttl: '60', priority: '10' });

function Row({ row, index, change, remove }) {
  const update = (field) => (e) => change({ ...row, [field]: e.target.value });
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
          value={row.type}
          onChange={(e) => change({ ...row, type: e.target.value, value: '' })}
        >
          {Object.keys(kinds).map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </label>
      <label className="z-data">
        记录值
        <input
          aria-label={'记录值 ' + index}
          value={row.value}
          onChange={update('value')}
          placeholder={samples[row.type]}
          spellCheck="false"
        />
      </label>
      <div className="z-nums">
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
    </div>
  );
}
export default function ZoneManager({ item, actions, wallet, notify, close }) {
  const dialog = useRef(null);
  const { label, domain, ns, id, record } = item;
  const [state, setState] = useState(null);
  const [rows, setRows] = useState([]);
  const [mode, setMode] = useState('web3');
  const [uri, setURI] = useState('');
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
        const initial = decodeRows(z.records);
        const raw = z.route && z.route !== 'dns' ? z.route : '';
        setURI(raw);
        setRows(initial);
        setMode(raw ? 'web3' : z.route === 'dns' ? 'dns' : record || z.revision ? 'url' : 'web3');
        setState({
          address,
          revision: z.revision,
          primary,
          initial,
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
  const active = () => !!dialog.current?.open;
  function report(text, kind, hash) {
    if (active()) setNote({ text, kind, hash });
    else notify(text, kind, hash);
  }
  const route = mode === 'dns' ? 'dns' : mode === 'web3' ? uri.trim() : '';
  let encoded, preview, issue;
  try {
    encoded = encodeRows(rows, domain);
    if (mode === 'web3' && !route && state?.route)
      throw Error('请填写 Web3 内容地址，或切换到主页链接。');
    preview = route ? gatewayTarget(route, encoded, domain) : record || '域名状态页';
  } catch (e) {
    issue = e.message;
  }
  const isPrimary = state?.primary === domain;
  const changed =
    state && (state.route !== route || JSON.stringify(rows) !== JSON.stringify(state.initial));
  const pending = actions.pending;
  function leave() {
    if (changed && !pending && !confirm('放弃尚未保存的修改？')) return;
    close();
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
      close();
      notify(domain + ' 已保存，网关约 15 秒更新。DNS 还需等待缓存到期。', 'ok');
    }
  }
  return (
    <dialog
      id="zone-editor"
      ref={dialog}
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
          关闭
        </button>
      </div>
      {error ? (
        <p className="warn">
          {error} <button onClick={() => setRetry((n) => n + 1)}>重试</button>
        </p>
      ) : !state ? (
        <p role="status">正在读取链上配置…</p>
      ) : (
        <>
          <section className="z-primary">
            <div>
              <strong>{isPrimary ? '当前主域名' : '钱包主域名'}</strong>
              <p className="small">
                {state.primary
                  ? '已选 ' + state.primary
                  : '选择后，区块浏览器会在钱包地址旁显示此域名。'}
              </p>
            </div>
            <button type="button" id="set-primary" disabled={pending} onClick={() => send(true)}>
              {isPrimary ? '取消主域名' : '设为主域名'}
            </button>
          </section>
          <fieldset disabled={pending}>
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
                  {name}
                </button>
              ))}
            </div>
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
                  原始内容地址公开上链，网关通过 HTTPS 打开。
                  {!route && !state.route ? '留空会保留原主页设置。' : ''}
                </p>
              </>
            ) : mode === 'dns' ? (
              <p className="small">
                网关将以 HTTP 跳到 @ 的首个公网 IPv4，找不到时使用公网 IPv6。请确认服务器支持直接用 IP
                访问，浏览器地址会改变。
              </p>
            ) : (
              <p className="small">使用原有主页链接。保存此模式后，可在域名管理页编辑网址。</p>
            )}
            <div className="z-preview" aria-live="polite">
              <span>网关预览</span>
              <span className={issue ? 'warn' : 'ok'}>{issue || preview}</span>
            </div>
            <div className="z-title">
              <h3>
                DNS 与子域名 <small>{rows.length} / 24</small>
              </h3>
              <button
                type="button"
                id="add-record"
                disabled={rows.length >= 24}
                onClick={() => setRows([...rows, blank()])}
              >
                ＋ 添加记录
              </button>
            </div>
            <p className="small">
              主机填 @ 表示根域，填 blog 即 blog.{domain}。TTL 为 30–300 秒。使用 NodeLoc DNS
              直连时，地址记录优先于网关。
            </p>
            {!rows.length && <div className="z-empty">尚无自定义记录，根域默认指向 NodeLoc 网关。</div>}
            {rows.map((r, i) => (
              <Row
                key={i}
                index={i + 1}
                row={r}
                change={(value) => setRows(rows.map((x, j) => (i === j ? value : x)))}
                remove={() => setRows(rows.filter((_, j) => i !== j))}
              />
            ))}
            {!id && ns === 1 && (
              <p className="small">
                普通域名续费后，须在原到期日前重新保存 DNS 和主域名，才能延长配置的有效期。
              </p>
            )}
          </fieldset>
          <div className="z-footer">
            <div aria-live="polite" className={note?.kind || 'small'}>
              {note?.text || '记录公开可见。保存需钱包确认并支付网络手续费。'}
              {note?.hash && (
                <a href={EXPLORER + '/tx/' + note.hash} target="_blank" rel="noreferrer">
                  {' '}
                  查看交易 ↗
                </a>
              )}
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
              保存解析
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
