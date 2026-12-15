import { useState, useRef, useEffect, useCallback } from 'react';
import { number, short, intervals, time, ago, units, reward } from '../lib/format.js';
import { Names, Address, Search, Status } from './Common.jsx';

const icons = {
  block: 'M12 2 21 7V17L12 22 3 17V7ZM3 7 12 12 21 7M12 12V22M7.5 4.5 16.5 9.5',
  tx: 'M3 7H21L17 3M21 17H3L7 21',
  index: 'm2 7 10-5 10 5-10 5L2 7Zm0 5 10 5 10-5M2 17l10 5 10-5',
  coin: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 16V8l6 8V8',
};
function Icon({ id }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true">
      <path d={icons[id]} />
    </svg>
  );
}
export function NodeState({ data: { blocks, tip } }) {
  const sync = tip === blocks[0]?.number;
  return (
    <span className={sync ? 'badge' : 'badge offline'}>
      {tip === null
        ? '节点暂不可用 · 展示索引数据'
        : sync
          ? '节点已连接 · 高度一致'
          : '节点已连接 · 索引同步中'}
    </span>
  );
}
export function Chart({ data }) {
  const points = intervals(data.blocks);
  if (!points.length) return <div className="muted">等待连续区块以计算出块间隔</div>;
  const peak = Math.max(...points.map((p) => p.delta));
  const mean = points.reduce((sum, p) => sum + p.delta, 0) / points.length;
  return (
    <>
      <div className="chart-title">
        <span>近 {points.length} 个出块间隔 · 平均</span>
        <b>{mean.toFixed(1)} 秒</b>
      </div>
      <div className="bars">
        {points.map(({ height, delta }, i) => (
          <a
            key={height}
            className="bar"
            href={'/block/' + height}
            aria-label={'区块 ' + height + '，出块间隔 ' + delta + ' 秒'}
            title={'#' + number(height) + ' · ' + delta + ' 秒'}
            style={{ '--delay': i * 16 + 'ms' }}
          >
            <i style={{ height: ((100 * delta) / peak).toFixed(2) + '%' }} />
          </a>
        ))}
      </div>
      <div className="axis">
        <span>#{number(points[0].height)}</span>
        <span>最长 {peak} 秒</span>
        <span>#{number(points.at(-1).height)}</span>
      </div>
    </>
  );
}
function values({ tip, total, blocks }) {
  const last = blocks[0]?.number,
    h = tip ?? last;
  return [
    tip === null ? '—' : number(tip),
    last == null ? '—' : number(last),
    number(total),
    h ? reward(h) : '—',
  ];
}
export function Stats({ data, previous }) {
  const old = previous && values(previous);
  const current = values(data);
  return ['block', 'index', 'tx', 'coin'].map((id, i) => (
    <div className={old && old[i] !== current[i] ? 'stat fresh' : 'stat'} key={id}>
      <div className="k">
        {
          [
            '当前区块高度',
            '已索引高度',
            '已索引交易',
            data.tip === null ? '索引高度的基础奖励' : '区块基础奖励',
          ][i]
        }
        <Icon id={id} />
      </div>
      <div className="v">
        {current[i]}
        {i === 3 && (
          <>
            {' '}
            <small>NLOC</small>
          </>
        )}
      </div>
    </div>
  ));
}
function Feed({ row: b, tx, now, fresh }) {
  return (
    <div className={fresh ? 'feed-row fresh' : 'feed-row'} data-row={b.hash}>
      <span className={tx ? 'glyph tx' : 'glyph'}>
        <Icon id={tx ? 'tx' : 'block'} />
      </span>
      <div className="feed-data">
        {tx ? (
          <>
            <div className="feed-top">
              <a className="mono" href={'/tx/' + b.hash}>
                {short(b.hash)}
              </a>
              <span className="num">{units(b.value)} NLOC</span>
            </div>
            <div className="feed-bottom">
              <span className="mono">
                <Address value={b.from_addr} compact /> →{' '}
                <Address value={b.to_addr || b.contract_address} compact />
              </span>
              <a href={'/block/' + b.block_number}>#{number(b.block_number)}</a>
              <Status status={b.status} />
            </div>
          </>
        ) : (
          <>
            <div className="feed-top">
              <a href={'/block/' + b.number}>#{number(b.number)}</a>
              <time title={time(b.timestamp) + ' UTC+8'}>{ago(b.timestamp, now)}</time>
            </div>
            <div className="feed-bottom">
              <span>
                矿工{' '}
                <span className="mono">
                  <Address value={b.miner} compact />
                </span>
              </span>
              <span>{b.tx_count} 笔交易</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
export function Activity(props) {
  return (
    <Names.Provider value={props.data.names || {}}>
      <Feeds {...props} />
    </Names.Provider>
  );
}
function Feeds({ data, previous }) {
  return ['blocks', 'txs'].map((key, i) => {
    const label = i ? '交易' : '区块',
      title = '最新' + label,
      rows = data[key].slice(0, 10);
    const old = previous && new Set(previous[key].slice(0, 10).map((r) => r.hash));
    return (
      <section key={key} className="panel" aria-label={title}>
        <div className="panel-head">
          <div>
            <p className="eyebrow">{i ? '02 / TRANSACTIONS' : '01 / BLOCKS'}</p>
            <h2>{title}</h2>
          </div>
          <a href={'/' + key}>全部{label} →</a>
        </div>
        {rows.length ? (
          rows.map((row) => (
            <Feed key={row.hash} row={row} now={data.now} tx={!!i} fresh={old && !old.has(row.hash)} />
          ))
        ) : (
          <div className="empty">暂无{label}记录</div>
        )}
      </section>
    );
  });
}
export default function Dashboard({ initial }) {
  const [state, setState] = useState({ data: initial });
  const [enabled, setEnabled] = useState(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const abort = useRef(null);
  const playing = useRef(false);
  const refresh = useCallback(async (force = false) => {
    const deferred = () =>
      document.hidden ||
      (!force &&
        (!playing.current ||
          document.querySelector('#activity :focus,#chart :focus') ||
          window.getSelection()?.isCollapsed === false));
    if (abort.current || deferred()) return;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
      const res = await fetch('/api/overview?format=data', {
        cache: 'no-store',
        signal: controller.signal,
      });
      if (!res.ok) throw Error();
      const data = await res.json();
      if (!Array.isArray(data.blocks) || !Array.isArray(data.txs)) throw Error();
      if (!deferred()) {
        setState((old) => ({ data, previous: old.data }));
        setNote(force ? '已刷新' : '');
      }
    } catch {
      if (force || playing.current) setNote('刷新失败，仍显示上次数据');
    } finally {
      clearTimeout(timer);
      abort.current = null;
      setBusy(false);
    }
  }, []);
  useEffect(() => {
    const media = matchMedia('(prefers-reduced-motion: reduce)');
    playing.current = !media.matches;
    setEnabled(playing.current);
    const reduce = () => {
      if (media.matches) {
        playing.current = false;
        setEnabled(false);
      }
    };
    const visible = () => refresh();
    media.addEventListener('change', reduce);
    document.addEventListener('visibilitychange', visible);
    return () => {
      media.removeEventListener('change', reduce);
      document.removeEventListener('visibilitychange', visible);
      abort.current?.abort();
    };
  }, [refresh]);
  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => refresh(), 15000);
    return () => clearInterval(id);
  }, [enabled, refresh]);
  function toggle() {
    playing.current = !enabled;
    setEnabled(!enabled);
    setNote(enabled ? '已暂停' : '');
    if (!enabled) refresh();
  }
  return (
    <>
      <section className={'hero' + (enabled === false ? ' live-off' : '')}>
        <div>
          <div className="hero-head">
            <p className="eyebrow">NODELOC NETWORK / 20261212</p>
            <span id="node-state">
              <NodeState {...state} />
            </span>
          </div>
          <h1>区块浏览器</h1>
          <Search />
        </div>
        <div
          className={state.previous ? 'chart loaded' : 'chart'}
          id="chart"
          role="group"
          aria-label="出块间隔，选择柱形查看区块"
        >
          <Chart {...state} />
        </div>
      </section>
      <div className="update">
        <span>
          更新于 <span id="as-of">{time(state.data.now)} UTC+8</span>
        </span>
        <div className="live-actions">
          <span role="status" id="live-note">
            {note}
          </span>
          <button type="button" id="live-toggle" hidden={enabled === null} onClick={toggle}>
            {enabled === false ? '自动更新' : '暂停更新'}
          </button>
          <button
            type="button"
            id="refresh"
            hidden={enabled === null}
            onClick={() => refresh(true)}
            disabled={busy}
          >
            立即刷新
          </button>
        </div>
      </div>
      <section className="stats" id="stats" aria-label="网络统计">
        <Stats {...state} />
      </section>
      <div className="activity" id="activity">
        <Activity {...state} />
      </div>
    </>
  );
}
