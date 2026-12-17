'use client';
import { memo, useEffect, useState, useRef, useId } from 'react';
import Icon from './Icon';
import { id } from 'ethers';
import { NFT, ZERO, brief, watchNFT, watchHint } from '../../lib/network';
import { domains } from '../../lib/domains';
import { gatewayUrl } from '../../lib/names';

export function localDate(ts) {
  const d = new Date(ts * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16)
    .replace('T', ' ');
}
export function useOwned(account, revision, results) {
  const cache = useRef(new Map());
  const [list, setList] = useState({}),
    [more, setMore] = useState(null);
  useEffect(() => {
    cache.current.clear();
    setMore(null);
  }, [account]);
  useEffect(() => {
    if (!account) {
      setList({});
      return;
    }
    const controller = new AbortController(),
      { signal } = controller;
    setList((old) => ({ ...old, loading: true }));
    (async () => {
      const { names, cursor, partial } = await domains.scan(
        account,
        more?.account === account && more.revision === revision ? more.block : null,
        signal,
      );
      signal.throwIfAborted();
      for (const name of cache.current.keys()) names.add(name);
      const queue = [...names];
      let failed = partial;
      for (let i = 0; i < queue.length; i += 4) {
        signal.throwIfAborted();
        await Promise.all(
          queue.slice(i, i + 4).map(async (name) => {
            try {
              const data = await domains.lookup(name, account);
              if (signal.aborted) return;
              if (data.holder === account || data.deposited) cache.current.set(name, data);
              else cache.current.delete(name);
            } catch {
              failed = true;
            }
          }),
        );
      }
      if (!signal.aborted)
        setList({ account, cursor, partial: failed, items: [...cache.current.values()] });
    })().catch(() => {
      if (!signal.aborted) setList({ account, partial: true, items: [...cache.current.values()] });
    });
    return () => controller.abort();
  }, [account, revision, more]);
  const active = list.account === account ? list : {};
  const cards = new Map((active.items || []).map((item) => [item.domain, item]));
  for (const item of results) {
    if (account && (item.holder === account || item.deposited)) cards.set(item.domain, item);
    else cards.delete(item.domain);
  }
  useEffect(() => {
    for (const item of results) {
      if (account && (item.holder === account || item.deposited)) cache.current.set(item.domain, item);
      else cache.current.delete(item.domain);
    }
  }, [account, results]);
  const items = [...cards.values()].sort(
    (a, b) => (a.expiry || Infinity) - (b.expiry || Infinity) || a.domain.localeCompare(b.domain),
  );
  const loading = !!account && (!active.items || active.loading);
  return {
    items,
    loading,
    cursor: active.cursor,
    partial: active.partial,
    earlier: () => setMore({ block: active.cursor, account, revision }),
  };
}
// The same name always has the same planet and sky. Gradient IDs are unique per card.
const Artwork = memo(function Artwork({ domain, edition }) {
  const uid = useId();
  const seed = parseInt(id(domain).slice(2, 10), 16);
  const hue = 154 + (seed % 135);
  const suffix = domain.lastIndexOf('.') - 1;
  const tilt = -30 + (seed % 21);
  const radius = 42 + (seed % 14);
  return (
    <div className="cover" style={{ '--tone': hue }}>
      <svg className="sky" aria-hidden="true" viewBox="0 0 360 160">
        <defs>
          <radialGradient id={uid + '-light'} cx="28%" cy="20%" r="79%">
            <stop stopColor="white" />
            <stop offset=".2" stopColor={`hsl(${hue - 12} 88% 78%)`} />
            <stop offset=".58" stopColor={`hsl(${hue + 12} 66% 41%)`} />
            <stop offset=".88" stopColor={`hsl(${hue + 16} 62% 13%)`} />
            <stop offset="1" stopColor={`hsl(${hue} 47% 24%)`} />
          </radialGradient>
          <clipPath id={uid + '-disk'}>
            <circle r={radius} />
          </clipPath>
        </defs>
        {Array.from({ length: 36 }, (_, i) => (
          <circle
            key={i}
            cx={(seed + i * 83) % 360}
            cy={((seed >>> 6) + i * i * 11) % 160}
            r={i % 6 === 0 ? 1.1 : 0.65}
            fill="#fff"
            opacity={0.25 + (i % 5) * 0.13}
          />
        ))}
        <g transform={`translate(270 71) rotate(${tilt})`}>
          <g className="planet">
            <ellipse
              rx="118"
              ry="38"
              fill="none"
              stroke="currentColor"
              opacity=".25"
              strokeDasharray="2 5"
            />
            <ellipse rx="90" ry="22" fill="none" stroke="currentColor" opacity=".45" />
            <circle r={radius} fill={`url(#${uid}-light)`} />
            <g clipPath={`url(#${uid}-disk)`} opacity=".2">
              {Array.from({ length: 14 }, (_, i) => (
                <path
                  key={i}
                  d={`M-55 ${i * 8 - 64}q54 22 110 -4`}
                  stroke="#fff"
                  strokeWidth={i % 3 === 0 ? 2 : 0.75}
                  fill="none"
                />
              ))}
            </g>
            <path d="M-90 0a90 22 0 0 0 180 0" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M-102 0a102 29 0 0 0 204 0" fill="none" stroke="white" opacity=".55" />
            <circle cx="-82" cy="17" r="3" fill="#fff" />
          </g>
        </g>
      </svg>
      <span className="edition">{edition}</span>
      <strong className={domain.length > 17 ? 'long-name' : undefined}>
        {domain.slice(0, suffix)}
        <span>{domain.slice(suffix)}</span>
      </strong>
    </div>
  );
});
const soon = (d) => !!d.expiry && d.expiry <= Date.now() / 1000 + 30 * 86400;
function Card({ item, index, personal, manage, move, openZone, wallet, notify }) {
  const { domain, id, receiver, deposited, expiry, record } = item;
  const visit = (
    <a href={gatewayUrl(domain)} target="_blank" rel="noopener noreferrer">
      访问网关 <Icon name="open" />
    </a>
  );
  const zone =
    NFT && !deposited ? (
      <button type="button" className="zone-link" data-zone={domain} onClick={() => openZone(item)}>
        <Icon name="settings" />
        解析管理
      </button>
    ) : null;
  const edit = deposited ? (
    <button className="resume" data-move={domain} onClick={() => move(item)}>
      继续迁移 / 取回
    </button>
  ) : (
    <button
      type="button"
      data-manage={domain}
      aria-label={'管理 ' + domain + ' 并设置跳转'}
      onClick={() => manage(domain, true)}
    >
      <Icon name="edit" />
      {item.route ? '管理域名' : '设置跳转'}
    </button>
  );
  const watch =
    NFT && id ? (
      <button
        className="secondary"
        data-watch={domain}
        title="添加到钱包"
        aria-label={'添加 ' + domain + ' 到钱包'}
        onClick={async () => {
          if (await watchNFT(wallet.session?.p, id)) notify(domain + ' NFT 已添加到钱包。', 'ok');
          else notify(watchHint(id), 'warn');
        }}
      >
        <Icon name="wallet" />
        {personal && '添加到钱包'}
      </button>
    ) : null;
  if (!personal)
    return (
      <li className="catalog-card">
        <div className="catalog-title">
          <strong>{domain}</strong>
          {visit}
        </div>
        <div className="z-shortcuts">
          {edit}
          {zone}
          {watch}
        </div>
      </li>
    );
  return (
    <li style={{ '--delay': Math.min(index, 5) * 55 + 'ms' }}>
      <Artwork
        domain={domain}
        edition={id ? 'ERC-721 / #' + id : deposited ? '迁移中' : 'NODELOC / V1'}
      />
      <div className="domain-body">
        <div className="domain-meta">
          <span className={soon(item) ? 'warn' : ''}>
            {!item.ns
              ? '永久有效'
              : expiry
                ? localDate(expiry).slice(0, 10) + ' 到期'
                : '到期时间待读取'}
          </span>
          <span>
            {item.route === 'dns'
              ? '跟随 DNS'
              : item.route
                ? 'Web3 主页'
                : record == null
                  ? '跳转待读取'
                  : record
                    ? '已设置跳转'
                    : '未设置跳转'}
          </span>
        </div>
        <div className="domain-actions">
          {edit}
          {zone}
        </div>
        <div className="domain-extra">
          {watch}
          {NFT && !deposited && !id && (
            <button className="secondary" data-move={domain} onClick={() => move(item)}>
              {receiver === ZERO ? '迁移 NFT' : '继续迁移'}
            </button>
          )}
          {visit}
        </div>
      </div>
    </li>
  );
}
export function Owned({ wallet, list, refresh, personal, manage, move, openZone, notify }) {
  const { account, balance } = wallet,
    { items, loading, cursor, partial } = list;
  const [expandedFor, setExpandedFor] = useState(null);
  const expanded = !!account && expandedFor === account;
  const limit = personal || expanded ? items.length : 1;
  const status = !account
    ? '连接购买时的钱包，直接设置跳转、续费或转让。'
    : loading
      ? '正在查找 ' + brief(account) + ' 的域名…'
      : brief(account) +
        ' · ' +
        (cursor != null
          ? '还有更早的记录可查询，也可直接输入完整域名。'
          : partial
            ? '列表可能不完整，可在下方输入完整域名管理。'
            : items.length
              ? '已连接钱包'
              : '暂未找到有效域名，可在下方查询或切换钱包。');
  return (
    <section className="page-intro" id="mine" aria-labelledby="names-title">
      <div className="mine-head">
        <div>
          <div className="eyebrow">NodeLoc / Domains</div>
          <h1 id="names-title">我的域名</h1>
        </div>
        <div>
          {!personal && (
            <a className="btn catalog-only" href="/names?view=mine">
              进入我的 →
            </a>
          )}
          {account ? (
            <button
              id="my-refresh"
              type="button"
              disabled={loading}
              onClick={refresh}
              aria-label="刷新域名"
              title="刷新域名"
            >
              <Icon name="refresh" />
              {personal && '刷新域名'}
            </button>
          ) : (
            <button id="my-connect" type="button" className="primary" onClick={wallet.open}>
              <Icon name="wallet" />
              连接钱包
            </button>
          )}
        </div>
      </div>
      <p id="my-status" role="status">
        {status}
      </p>
      {personal && (
        <dl className="mine-only overview-metrics" aria-label="域名概览">
          <div>
            <dt>持有域名</dt>
            <dd id="my-count">{account ? items.length : '—'}</dd>
          </div>
          <div>
            <dt>30 天内到期</dt>
            <dd id="my-soon">{account ? items.filter(soon).length : '—'}</dd>
          </div>
          <div>
            <dt>钱包余额 · NLOC</dt>
            <dd id="my-balance">
              {balance ? (
                <a
                  href="#accountInfo"
                  title={balance + ' NLOC'}
                  aria-label={'完整余额 ' + balance + ' NLOC，查看钱包详情'}
                >
                  {balance.replace(/(\.\d{4})\d+$/, '$1…')}
                </a>
              ) : (
                '—'
              )}
            </dd>
          </div>
        </dl>
      )}
      <ul id="my-list" className={personal ? undefined : 'catalog-list'} aria-label="当前钱包持有的域名">
        {items.slice(0, limit).map((item, index) => (
          <Card
            key={item.domain}
            index={index}
            {...{ item, personal, move, manage, openZone, wallet, notify }}
          />
        ))}
      </ul>
      {!personal && items.length > 1 && (
        <button
          className="catalog-more"
          type="button"
          aria-expanded={expanded}
          aria-controls="my-list"
          onClick={() => setExpandedFor(expanded ? null : account)}
        >
          {expanded ? '收起域名' : '显示全部 ' + items.length + ' 个域名'}
          <Icon name="down" />
        </button>
      )}
      {cursor != null && !loading && (
        <button type="button" id="my-earlier" onClick={list.earlier}>
          查找更早的域名
        </button>
      )}
      {personal && (
        <p className="mine-only" id="my-subtitle">
          <span id="migration-status">
            {NFT && items.some((item) => !item.id) && '旧域名可以迁移为 NFT，也可以继续使用原合约。'}
          </span>
          <a href="/names">
            注册新域名 <Icon name="arrow" />
          </a>
        </p>
      )}
    </section>
  );
}
