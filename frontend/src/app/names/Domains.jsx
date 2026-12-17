'use client';
import { useState, useRef, useCallback, useEffect } from 'react';
import { parseName } from '../../lib/names';
import { domains } from '../../lib/domains';
import { ZERO } from '../../lib/network';
import { Owned, useOwned } from './Owned';
import { Result } from './Records';
import { useWallet } from './useWallet';
import { useActions } from './useActions';
import { WalletPanel, Toast } from './WalletPanel';
import ZoneManager from './ZoneManager';
import { Send } from './Send';
import { Migration, useMigration } from './Migration';

function url(personal, query) {
  const params = new URLSearchParams();
  if (personal) params.set('view', 'mine');
  if (query) params.set('name', query);
  return '/names' + (params.size ? '?' + params : '');
}
const empty = [];
export default function Domains({ personal, preset }) {
  const [text, setText] = useState(preset);
  const [query, setQuery] = useState({ value: preset, focus: true });
  const [response, setResponse] = useState(null);
  const [toast, setToast] = useState(null);
  const [revision, setRevision] = useState(0);
  const timeout = useRef(null);
  const notify = useCallback((message, kind = '', hash = null) => {
    clearTimeout(timeout.current);
    setToast({ message, kind, hash });
    if (kind === 'ok') timeout.current = setTimeout(() => setToast(null), 6000);
  }, []);
  useEffect(() => () => clearTimeout(timeout.current), []);
  const refresh = () => setRevision((n) => n + 1);
  const wallet = useWallet(notify, revision);
  const { account } = wallet;
  useEffect(() => {
    // A receipt for the previous session will not update this account's UI.
    setToast((value) => (['signing', 'pending'].includes(value?.kind) ? null : value));
  }, [wallet.session]);
  const actions = useActions(wallet, notify, refresh);
  function manage(raw, focus = false) {
    const value = raw.trim().toLowerCase();
    setText(value);
    setQuery({ value, focus, submitted: true });
    if (parseName(value)) history.replaceState(null, '', url(personal, value));
  }
  useEffect(() => {
    if (!query.value && !query.submitted) return;
    let active = true;
    const name = parseName(query.value);
    const done = (data) => {
      if (!active) return;
      // A background refresh after a receipt must not steal focus from the active dialog.
      setResponse((previous) => ({
        query,
        account,
        revision,
        ...data,
        focus: query.focus && (previous?.query !== query || previous?.account !== account),
      }));
    };
    if (!name) {
      done({ error: '请检查名字，使用 3–32 位小写字母、数字或连字符，避开保留名。' });
      return;
    }
    Promise.all(['.nodeloc', '.loc'].map((suffix) => domains.lookup(name.label + suffix, account)))
      .then(([identity, loc]) => {
        const locFirst = name.explicit
          ? name.ns === 1
          : loc.holder === account || (identity.holder !== account && loc.holder !== ZERO);
        const results = locFirst ? [loc, identity] : [identity, loc];
        done({ results, only: personal && name.explicit });
      })
      .catch((err) => done({ error: '查询失败：' + err.message }));
    return () => {
      active = false;
    };
  }, [query, account, revision, personal]);
  const current =
    response?.account === account && response.query === query && response.revision === revision
      ? response
      : null;
  const loading = !!(query.value || query.submitted) && !current;
  const results = current?.results || empty;
  const list = useOwned(account, revision, results);
  const { item, move } = useMigration({ personal, wallet, list, query: query.value });
  const focus = results.find((x) => x.holder === account);
  const [dialog, setDialog] = useState(null);
  const zoneItem = dialog?.session === wallet.session ? dialog?.item : null;
  const openZone = (item) => setDialog({ item, session: wallet.session });
  const common = { wallet, notify, actions, move, manage, openZone };
  function connect() {
    setQuery((q) => ({ ...q, focus: true }));
    wallet.open();
  }
  return (
    <>
      <Owned {...common} {...{ personal, list, refresh }} />
      {zoneItem && <ZoneManager {...common} item={zoneItem} close={() => setDialog(null)} />}
      {item && <Migration {...common} item={item} />}
      <div className="tool-grid">
        <div className="column">
          <section className="card domain-search" aria-labelledby="search-heading">
            <div className="card-label">01 / 查询</div>
            <h2 id="search-heading">{personal ? '管理域名' : '查找和管理域名'}</h2>
            <label className="search-label" htmlFor="labelInput">
              域名或用户名
            </label>
            <form
              className="row"
              onSubmit={(e) => {
                e.preventDefault();
                manage(text);
              }}
            >
              <input
                id="labelInput"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="如 lezi.loc"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck="false"
                aria-describedby="search-help"
              />
              <button id="queryBtn" className="primary" type="submit">
                查询 / 管理
              </button>
            </form>
            <p className="small field-help" id="search-help">
              3–32 位小写字母、数字或连字符；连字符不能在首尾。可带 .nodeloc 或 .loc 后缀。
            </p>
            <div id="queryResult" aria-live="polite" aria-busy={loading}>
              {loading ? (
                <div className="status">查询中…</div>
              ) : current?.error ? (
                <div className="status err">{current.error}</div>
              ) : (
                results
                  .slice(0, current?.only ? 1 : 2)
                  .map((item) => (
                    <Result
                      key={item.domain}
                      item={item}
                      {...common}
                      connect={connect}
                      focus={current.focus && focus === item}
                    />
                  ))
              )}
            </div>
            <noscript>
              <p className="notice">查询域名需要 JavaScript。</p>
            </noscript>
          </section>
          <section className="card rules" aria-labelledby="spaces-heading">
            <h2 id="spaces-heading">两类域名</h2>
            <p className="small">
              <strong>.nodeloc</strong> 对应论坛用户名，凭证认领后永久有效。主页网关是{' '}
              <code>名字_nl.nloc.cc</code>。
            </p>
            <p className="small">
              <strong>.loc</strong> 支持注册、转让和续费，每期 365 天。3 位、4 位和至少 5
              位的注册费分别为 1,000、500 和 100 NLOC。主页网关是 <code>名字.nloc.cc</code>。
            </p>
          </section>
        </div>
        <div className="column">
          <WalletPanel wallet={wallet} path={url(personal, query.value)} />
          <Send wallet={wallet} notify={notify} />
        </div>
      </div>
      <Toast toast={toast} close={() => setToast(null)} />
    </>
  );
}
