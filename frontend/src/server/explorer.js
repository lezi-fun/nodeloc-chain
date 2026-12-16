import { primaryNames, searchOwner } from './identity.js';
import { parseName } from '../lib/names.js';
import { getDb, nodeRpc, status } from './db.js';
import { ADDRESS, HASH } from '../lib/network.js';
import { heightKey, number } from '../lib/format.js';

const labels = {
  '0x32348431b942d93bc05a731881679fd1854b322a': '社区金库',
  '0xbbb6ced77842c01a820cc04c698723166ca3889c': '域名注册合约',
  '0x10f01e288c4bbb4937b048cdc114df23b720aa8b': '域名解析合约',
};
const all = (sql, ...args) =>
  getDb()
    .prepare(sql)
    .all(...args)
    .map((r) => ({ ...r }));
const one = (sql, ...args) => all(sql, ...args)[0] || null;
const count = (sql, ...args) => one('SELECT count(*) AS n FROM ' + sql, ...args).n;
const recent = ' ORDER BY block_number DESC, tx_index DESC';
const fields = 'hash,block_number,from_addr,to_addr,contract_address,value,status';
let cache,
  expires = 0;
async function snapshot() {
  const tip = await nodeRpc('eth_blockNumber').catch(() => null);
  const data = {
    tip: tip == null ? null : Number(tip),
    total: status().total_txs,
    now: Math.floor(Date.now() / 1000),
    blocks: all('SELECT hash,number,timestamp,miner,tx_count FROM blocks ORDER BY number DESC LIMIT 31'),
    txs: all('SELECT ' + fields + ' FROM txs' + recent + ' LIMIT 10'),
  };
  data.names = await primaryNames(data);
  return data;
}
export function overview() {
  if (!cache || Date.now() >= expires) {
    expires = Infinity;
    cache = snapshot().finally(() => {
      expires = Date.now() + 2000;
    });
  }
  return cache;
}
const invalid = (title, message, code = 400) => ({ title, message, code });
const first = (value) => String(Array.isArray(value) ? value[0] : value || '');
async function load(kind, { query, params }) {
  const raw = first(query.page).trim();
  const page = /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw) * 50) ? Number(raw) : 0;
  const per = kind === 'address' ? 50 : 25,
    offset = per * page;
  const key = first(params?.key).toLowerCase();
  if (kind === 'home') return { title: '首页', data: await overview() };
  if (kind === 'blocks')
    return {
      title: '区块列表',
      page,
      per,
      total: count('blocks'),
      rows: all('SELECT * FROM blocks ORDER BY number DESC LIMIT ? OFFSET ?', per, offset),
    };
  if (kind === 'txs')
    return {
      title: '交易列表',
      page,
      per,
      total: count('txs'),
      rows: all('SELECT ' + fields + ' FROM txs' + recent + ' LIMIT ? OFFSET ?', per, offset),
    };
  if (kind === 'search') {
    const term = first(query.q).trim().toLowerCase();
    const domain = parseName(term);
    if (domain?.explicit) {
      try {
        const holder = await searchOwner(domain.domain);
        return holder
          ? { location: '/address/' + holder }
          : invalid('搜索', '该域名未注册、已到期或正在迁移。', 404);
      } catch {
        return invalid('搜索', '节点暂不可用，请稍后重试。', 502);
      }
    }
    if (ADDRESS.test(term)) return { location: '/address/' + term };
    if (HASH.test(term)) {
      let tx = one('SELECT 1 FROM txs WHERE hash=?', term);
      if (!tx && !one('SELECT 1 FROM blocks WHERE hash=?', term))
        tx = await nodeRpc('eth_getTransactionByHash', [term]).catch(() => null);
      return { location: (tx ? '/tx/' : '/block/') + term };
    }
    const n = heightKey(term);
    if (n !== null) return { location: '/block/' + n };
    return invalid(
      '搜索',
      '没认出这个查询，请输入 .loc 或 .nodeloc 域名、地址（0x + 40 位）、交易哈希（0x + 64 位）或区块号。',
    );
  }
  if (kind === 'block') {
    const hash = HASH.test(key);
    if (!hash && (!/^\d+$/.test(key) || heightKey(key) === null))
      return invalid('区块', '区块号格式不对。');
    const b = hash
      ? one('SELECT * FROM blocks WHERE hash=?', key)
      : one('SELECT * FROM blocks WHERE number=?', key);
    if (!b) return invalid('区块', '没找到这个区块，可能还没挖出来或未索引。', 404);
    const rows = all(
      'SELECT ' +
        fields +
        ',effective_gas_price,gas_used FROM txs WHERE block_number=? ORDER BY tx_index',
      b.number,
    );
    const fees = rows.reduce(
      (sum, t) => sum + BigInt(t.effective_gas_price || 0) * BigInt(t.gas_used || 0),
      0n,
    );
    return {
      title: '区块 #' + number(b.number),
      b,
      fees: String(fees),
      rows,
      now: Math.floor(Date.now() / 1000),
      next: !!one('SELECT 1 FROM blocks WHERE number=?', b.number + 1),
    };
  }
  if (kind === 'tx') {
    if (!HASH.test(key)) return invalid('交易', '交易哈希格式不对。');
    const t = one(
      'SELECT t.*,b.timestamp FROM txs t LEFT JOIN blocks b ON b.number=t.block_number WHERE t.hash=?',
      key,
    );
    if (t) return { title: '交易详情', t };
    const pending = await nodeRpc('eth_getTransactionByHash', [key]).catch(() => null);
    if (!pending) return invalid('交易', '没找到这笔交易，可能还没上链，稍后再查。', 404);
    return {
      title: '交易详情',
      hash: key,
      waiting: pending.blockNumber == null ? null : Number(pending.blockNumber),
    };
  }
  if (kind === 'address') {
    if (!ADDRESS.test(key)) return invalid('地址', '地址格式不对。');
    const from = 'txs WHERE from_addr=? OR to_addr=? OR contract_address=?';
    let balance = null,
      nonce = null,
      contract = false;
    try {
      const [wei, txs, code] = await Promise.all(
        ['eth_getBalance', 'eth_getTransactionCount', 'eth_getCode'].map((m) =>
          nodeRpc(m, [key, 'latest']),
        ),
      );
      balance = String(BigInt(wei));
      nonce = String(BigInt(txs));
      contract = !!code && !['0x', '0x0'].includes(code);
    } catch {}
    return {
      title: contract ? '合约地址' : '地址',
      address: key,
      label: labels[key] || null,
      balance,
      nonce,
      page,
      per,
      total: count(from, key, key, key),
      mined: count('blocks WHERE miner=?', key),
      rows: all(
        'SELECT ' + fields + ' FROM ' + from + recent + ' LIMIT ? OFFSET ?',
        key,
        key,
        key,
        per,
        offset,
      ),
    };
  }
  return invalid('404', '页面不存在，', 404);
}
export async function explorerProps(ctx, kind) {
  const { res, req } = ctx;
  res.setHeader('Cache-Control', 'no-store');
  const host = req.headers.host?.split(':')[0].toLowerCase().replace(/\.$/, '');
  const root =
    process.env.SITE_ROLE === 'explorer' || ['explorer.nloc.cc', 'explorer2.nloc.cc', 'browser.nloc.cc', 'explorer.localhost'].includes(host)
      ? '/'
      : '/explorer';
  try {
    const result = await load(kind, ctx);
    if (result.location) return { redirect: { destination: result.location, statusCode: 302 } };
    if (result.code) res.statusCode = result.code;
    const names = result.data ? {} : await primaryNames(result);
    return { props: { kind, root, ...result, names } };
  } catch (err) {
    console.error('Explorer:', err.message);
    res.statusCode = 500;
    return { props: { root, kind: 'error', title: '出错', message: '服务器开小差了，稍后刷新。' } };
  }
}
