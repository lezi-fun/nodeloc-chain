'use client';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useDiscovery, identify } from '../../components/Wallets';
import { ADDRESS, request, CHAIN_ID, brief, switchNetwork, rpc } from '../../lib/network';
import { domains } from '../../lib/domains';
import { units } from '../../lib/format';

function saved(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function remember(name) {
  try {
    if (name) {
      localStorage.setItem('nloc-wallet-connected', name);
      localStorage.removeItem('nloc-wallet-paused');
    } else {
      localStorage.removeItem('nloc-wallet-connected');
      localStorage.setItem('nloc-wallet-paused', '1');
    }
  } catch {}
}
async function accounts({ p }) {
  let timer;
  try {
    return await Promise.race([
      request(p, 'eth_accounts'),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), 1800);
      }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
export function useWallet(notify, revision) {
  const discovery = useDiscovery();
  const { options } = discovery;
  const [session, setSession] = useState(null),
    [busy, setBusy] = useState(false);
  const [info, setInfo] = useState({});
  const [probe, retry] = useState(0);
  const [signer, setSigner] = useState(null);
  const [oauthAdmin, setOauthAdmin] = useState(null);
  const current = useRef(null),
    connecting = useRef(false),
    asked = useRef(false),
    paused = useRef(false);
  const sessionFor = useCallback((item, address) => {
    const next = address ? { ...item, address: address.toLowerCase() } : null;
    current.current = next;
    setSession(next);
    setInfo({});
  }, []);
  const connect = useCallback(
    async (item, authorized) => {
      if (connecting.current || current.current) return;
      connecting.current = true;
      setBusy(true);
      try {
        if (!authorized) notify('正在连接 ' + item.name + '，请在钱包中确认…');
        const list = authorized || (await request(item.p, 'eth_requestAccounts'));
        if (!ADDRESS.test(list?.[0])) throw Error('钱包没有返回账户');
        paused.current = false;
        remember(item.name);
        sessionFor(item, list[0]);
        if (!authorized) notify('已连接 ' + item.name + ' · ' + brief(list[0]), 'ok');
        try {
          if (
            Number(await request(item.p, 'eth_chainId')) !== CHAIN_ID &&
            current.current?.p === item.p
          ) {
            await switchNetwork(item.p);
            retry((i) => i + 1);
          }
        } catch {
          notify('钱包已连接。修改域名前请在钱包面板切换到 NodeLoc。', 'warn');
        }
      } catch (e) {
        notify(e.code === 4001 ? '已取消连接，可稍后选择钱包。' : '连接失败：' + e.message, 'warn');
      } finally {
        connecting.current = false;
        setBusy(false);
      }
    },
    [notify, sessionFor],
  );
  useEffect(() => {
    domains
      .reg('claimSigner')
      .then((s) => setSigner(s.toLowerCase()))
      .catch(() => {});
  }, [revision]);
  useEffect(() => {
    // 管理员以 NodeLoc OAuth 回调绑定的会话为准，不再只看钱包地址。
    fetch('/api/auth/nodeloc/session')
      .then((r) => (r.ok ? r.json() : null))
      .then((s) => setOauthAdmin(s?.admin ? s.username : null))
      .catch(() => {});
    const claimErr = new URLSearchParams(location.search).get('claim_error');
    if (claimErr)
      notify(
        {
          invalid_username: '你的 NodeLoc 用户名不符合域名规则（3–32 位小写字母、数字或连字符），无法自助认领。',
          already_claimed: '这个 .nodeloc 已被认领。',
          not_enabled: '自助认领待启用（claimSigner 尚未切换）。',
          rate_limited: '认领请求太频繁，请稍后再试。',
          exchange_failed: 'NodeLoc 登录失败：若提示 redirect_uri 不匹配，需管理员在 NodeLoc 后台加回调地址。',
        }[claimErr] || 'NodeLoc 登录认领失败（' + claimErr + '），请重试。',
        'warn',
      );
    const err = new URLSearchParams(location.search).get('admin_error');
    if (err)
      notify(
        err === 'not_admin'
          ? '该 NodeLoc 账号不是管理员，已拒绝。'
          : 'NodeLoc 管理员登录失败（' + err + '），请重试。',
        'warn',
      );
  }, [notify]);
  useEffect(() => {
    const off = [];
    const restore = () => {
      if (!document.hidden && !current.current) retry((i) => i + 1);
    };
    function watch(p, type, fn) {
      if (!p.on) return;
      p.on(type, fn);
      off.push(() => p.removeListener?.(type, fn));
    }
    for (const item of options) {
      const { p } = item;
      watch(p, 'accountsChanged', (list) => {
        if (current.current?.p !== p) {
          if (list?.length) restore();
          return;
        }
        if (!ADDRESS.test(list?.[0])) {
          sessionFor(null, null);
          notify('钱包已锁定或断开，解锁后将尝试恢复。', 'warn');
        } else if (list[0].toLowerCase() !== current.current.address) sessionFor(item, list[0]);
      });
      watch(p, 'chainChanged', () => {
        if (current.current?.p === p) retry((i) => i + 1);
      });
      watch(p, 'disconnect', () => {
        if (current.current?.p === p) sessionFor(null, null);
      });
      watch(p, 'connect', restore);
    }
    for (const [target, event] of [
      [window, 'focus'],
      [window, 'pageshow'],
      [document, 'visibilitychange'],
    ]) {
      target.addEventListener(event, restore);
      off.push(() => target.removeEventListener(event, restore));
    }
    return () => off.forEach((remove) => remove());
  }, [options, notify, sessionFor]);
  useEffect(() => {
    if (session || !options.length || paused.current || saved('nloc-wallet-paused')) return;
    let active = true;
    const timer = setTimeout(async () => {
      const last = saved('nloc-wallet-connected');
      const candidates = options.filter((o) => !last || o.name === last || identify(o.p) === last);
      const lists = await Promise.all(candidates.map(accounts));
      if (!active || connecting.current || current.current || paused.current) return;
      const index = lists.findIndex((list) => ADDRESS.test(list?.[0]));
      if (index >= 0) return connect(candidates[index], lists[index]);
      if (last && !asked.current && lists.some(Array.isArray)) {
        asked.current = true;
        connect(candidates[lists.findIndex(Array.isArray)]);
      }
    }, 80);
    return () => {
      clearTimeout(timer);
      active = false;
    };
  }, [session, options, connect, probe]);
  useEffect(() => {
    if (!session) return;
    let active = true;
    Promise.all([
      request(session.p, 'eth_chainId'),
      rpc('eth_getBalance', [session.address, 'latest']).catch(() => null),
    ])
      .then(([chain, bal]) => {
        if (active)
          setInfo({ chain: Number(chain), balance: bal === null ? null : units(bal, 18, false) });
      })
      .catch(() => {
        if (active) notify('读取账户状态失败，请刷新。', 'warn');
      });
    return () => {
      active = false;
    };
  }, [session, probe, revision, notify]);
  const disconnect = () => {
    paused.current = true;
    remember(null);
    sessionFor(null, null);
    notify('本页已断开，自动连接已暂停。选择钱包后会恢复。', 'ok');
  };
  function open() {
    if (!session && options.length === 1) return connect(options[0]);
    document.getElementById('wallet-panel')?.scrollIntoView({ block: 'center' });
  }
  async function change() {
    try {
      await switchNetwork(session.p);
      retry((i) => i + 1);
      notify('已切换到 NodeLoc 网络。', 'ok');
    } catch (err) {
      notify(err.code === 4001 ? '你取消了切换。' : '切换失败：' + err.message, 'warn');
    }
  }
  async function ready() {
    if (!session) {
      open();
      throw Error('先连接钱包再操作（查询不用连）。');
    }
    if (current.current !== session) throw Error('钱包账户已切换，请重新操作。');
    const chain = await request(session.p, 'eth_chainId');
    if (Number(chain) !== CHAIN_ID) {
      open();
      throw Error('当前不在 NodeLoc 网络，请在钱包面板切换网络。');
    }
    if (current.current !== session) throw Error('钱包账户已切换，请重新操作。');
  }
  return {
    ...discovery,
    ...info,
    session,
    current,
    busy,
    connect,
    change,
    disconnect,
    open,
    ready,
    account: session?.address || null,
    admin: !!oauthAdmin,
    oauthAdmin,
    signerAdmin: !!session && session.address === signer,
  };
}
