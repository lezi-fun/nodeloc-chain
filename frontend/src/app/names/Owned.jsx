'use client';
import { useEffect, useState, useRef } from 'react';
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
function Artwork({ domain, edition }) {
  const seed = parseInt(id(domain).slice(2, 10), 16);
  const hue = 145 + (seed % 150),
    cx = 211 + (seed % 72),
    cy = 10 + ((seed >>> 8) % 48);
  return (
    <div className="cover" style={{ '--tone': hue }}>
      <svg aria-hidden="true" viewBox="0 0 320 145" preserveAspectRatio="none">
        <circle cx={cx} cy={cy} r="24" fill={'hsl(' + (hue + 35) + ' 87% 80%)'} />
        {Array.from({ length: 17 }, (_, i) => {
          const y = 61 + i * 4;
          return (
            <path
              key={i}
              d={'M-5 ' + (y + 8) + ' Q75 ' + (y - 38 + i) + ' 155 ' + y + ' T330 ' + (y - 28 - i)}
              stroke={'hsl(' + (hue + i * 2) + ' 78% 73%)'}
              strokeOpacity={0.6 - i / 35}
              fill="none"
              strokeWidth="1.3"
            />
          );
        })}
      </svg>
      <span className="edition">{edition}</span>
      <strong>{domain}</strong>
    </div>
  );
}
const soon = (d) => !!d.expiry && d.expiry <= Date.now() / 1000 + 30 * 86400;
function Card({ item, personal, manage, move, openZone, wallet, notify }) {
  const { domain, id, receiver, deposited, expiry, record } = item;
  const visit = (
    <a href={gatewayUrl(domain)} target="_blank" rel="noopener noreferrer">
      访问网关 ↗
    </a>
  );
  const zone =
    NFT && !deposited ? (
      <button type="button" className="zone-link" data-zone={domain} onClick={() => openZone(item)}>
        Web3 · DNS · 主域名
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
      管理 · 设置跳转 →
    </button>
  );
  const watch =
    NFT && id ? (
      <button
        className="secondary"
        data-watch={domain}
        onClick={async () => {
          if (await watchNFT(wallet.session?.p, id)) notify(domain + ' NFT 已添加到钱包。', 'ok');
          else notify(watchHint(id), 'warn');
        }}
      >
        添加到钱包
      </button>
    ) : null;
  if (!personal)
    return (
      <li>
        <div>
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
    <li>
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
        {zone}
        <div className="domain-actions">
          {edit}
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
              ? '选中域名即可设置跳转、续费或转让。'
              : '暂未找到有效域名，可在下方查询或切换钱包。');
  return (
    <section className="page-intro" id="mine" aria-labelledby="names-title">
      <div className="mine-head">
        <div>
          <div className="eyebrow">MY DOMAINS / 域名管理</div>
          <h1 id="names-title">我的域名</h1>
        </div>
        <div>
          {!personal && (
            <a className="btn catalog-only" href="/names?view=mine">
              进入我的 →
            </a>
          )}
          {account ? (
            <button id="my-refresh" type="button" disabled={loading} onClick={refresh}>
              刷新域名
            </button>
          ) : (
            <button id="my-connect" type="button" className="primary" onClick={wallet.open}>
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
            <dd id="my-balance">{balance ?? '—'}</dd>
          </div>
        </dl>
      )}
      <ul id="my-list" aria-label="当前钱包持有的域名">
        {items.map((item) => (
          <Card key={item.domain} {...{ item, personal, move, manage, openZone, wallet, notify }} />
        ))}
      </ul>
      {cursor != null && !loading && (
        <button type="button" id="my-earlier" onClick={list.earlier}>
          查找更早的域名
        </button>
      )}
      {personal && (
        <p className="mine-only" id="my-subtitle">
          <span id="migration-status">
            {NFT
              ? '旧域名可选择迁移为 NFT，也可继续使用原合约。'
              : 'NFT 迁移尚未启用，现有域名可正常管理。'}
          </span>
          <a href="/names">注册新域名 →</a>
        </p>
      )}
    </section>
  );
}
