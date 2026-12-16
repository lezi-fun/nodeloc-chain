import ip from 'ipaddr.js';
import { getBytes, hexlify, toUtf8Bytes, toUtf8String } from 'ethers';
import { targetUrl } from './names.js';

import { kinds, byNumber, unknownKind, encodeRdata, decodeRdata, rawValue } from './rdata.js';
export { kinds };
const isAddress = (t) => t === 'A' || t === 'AAAA';
function dnsName(name, relative) {
  const value = name.trim().toLowerCase().replace(/\.$/, '');
  if (relative && (value === '@' || !value)) return '';
  if (
    !value ||
    value.length > 253 ||
    (!relative && !value.includes('.')) ||
    value
      .split('.')
      .some(
        (label, index) =>
          !(relative && index === 0 && label === '*') &&
          (!/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label) ||
            (!relative && label.includes('_'))),
      )
  )
    throw Error(
      relative
        ? '请输入相对主机名，例如 @、blog、*.dev 或 api.dev。'
        : '目标应为完整域名，例如 mail.example.org。',
    );
  return value;
}

export function decodeRows(records) {
  return records.map((r) => {
    const type = byNumber.get(Number(r.kind)) || 'TYPE';
    const row = { host: r.host || '@', type, ttl: String(r.ttl), priority: String(r.priority) };
    if (type === 'TYPE') row.code = String(r.kind);
    try {
      if (isAddress(type)) row.value = ip.fromByteArray([...getBytes(r.data)]).toString();
      else if (['CNAME', 'MX', 'TXT'].includes(type)) row.value = toUtf8String(r.data);
      else row.value = decodeRdata(type, r.data);
    } catch {
      // Imported non-canonical data stays intact until the user replaces it.
      row.raw = hexlify(r.data);
      row.value = rawValue(r.data);
    }
    return row;
  });
}

export function encodeRows(rows, domain) {
  if (rows.length > 24) throw Error('每个域名最多保存 24 条记录。');
  const hosts = new Map(),
    aliases = new Map();
  let total = 0;
  const encoded = rows.map((row, i) => {
    try {
      const host = dnsName(row.host, true);
      const full = host ? host + '.' + domain : domain;
      if (full.length > 253 || host === domain || host.endsWith('.' + domain))
        throw Error('主机只需填写子域名前缀。');
      const { type } = row,
        kind = type === 'TYPE' ? unknownKind(row.code) : kinds[type];
      if (!Number.isInteger(kind)) throw Error('请选择支持的记录类型。');
      if (type === 'SOA' && host) throw Error('SOA 只能设置在根域 @。');
      const ttl = Number(row.ttl),
        priority = type === 'MX' ? Number(row.priority) : 0;
      if (!Number.isInteger(ttl) || ttl < 30 || ttl > 300) throw Error('TTL 范围为 30–300 秒。');
      if (
        !Number.isInteger(priority) ||
        priority < 0 ||
        priority > 65535 ||
        (type === 'MX' && String(row.priority).trim() === '')
      )
        throw Error('MX 优先级范围为 0–65535。');
      let data;
      if (row.raw && rawValue(row.raw) === row.value) data = row.raw;
      else if (isAddress(type)) {
        const value = row.value.trim();
        if (
          value.includes('%') ||
          !(type === 'A' ? ip.IPv4.isValidFourPartDecimal(value) : ip.IPv6.isValid(value))
        )
          throw Error(type === 'A' ? '请输入 IPv4 地址。' : '请输入 IPv6 地址。');
        data = hexlify(Uint8Array.from(ip.parse(value).toByteArray()));
      } else if (type === 'TXT') {
        const bytes = toUtf8Bytes(row.value);
        if (!bytes.length) throw Error('请填写 TXT 文本。');
        data = hexlify(bytes);
      } else if (type === 'CNAME' || type === 'MX') {
        const nullMX = type === 'MX' && row.value.trim() === '.';
        if (nullMX && priority !== 0) throw Error('空 MX 的优先级须为 0。');
        const target = nullMX ? '.' : dnsName(row.value, false);
        if (type === 'CNAME') aliases.set(full, target);
        data = hexlify(toUtf8Bytes(target));
      } else {
        data = encodeRdata(type, row.value);
        if (type === 'DNAME') {
          const target = decodeRdata(type, data);
          if (host.startsWith('*') || target === full || target.endsWith('.' + full))
            throw Error('DNAME 不能使用泛解析，也不能指向自身或下级域名。');
        }
      }
      const length = getBytes(data).length;
      if (length > 2048) throw Error('单条记录值最多 2048 字节。');
      total += length;
      if (total > 12288) throw Error('所有记录值合计最多 12288 字节。');
      const siblings = hosts.get(host) || [];
      for (const r of siblings) {
        if (kind === 5 || r.kind === 5) throw Error('同一主机的 CNAME 不能与其他记录并存。');
        if (r.kind === kind && (kind === 6 || kind === 39))
          throw Error('同一主机只允许一条 ' + type + ' 记录。');
        if (r.kind === 15 && kind === 15 && (data === '0x2e' || r.data === '0x2e'))
          throw Error('空 MX 不能与其他 MX 并存。');
        if (r.kind === kind && r.ttl !== ttl) throw Error('同一主机同类型的 TTL 应保持一致。');
        if (r.kind === kind && r.priority === priority && r.data === data) throw Error('记录重复。');
      }
      const record = { host, kind, priority, ttl, data };
      siblings.push(record);
      hosts.set(host, siblings);
      return record;
    } catch (e) {
      throw Error('第 ' + (i + 1) + ' 条 · ' + e.message);
    }
  });
  for (const [host, group] of hosts) {
    if (
      group.some((r) => r.kind === 39) &&
      [...hosts.keys()].some((h) => h !== host && (!host || h.endsWith('.' + host)))
    )
      throw Error('DNAME 会覆盖下级域名，请先移除冲突的子域记录。');
  }
  for (const start of aliases.keys()) {
    let key = start;
    const seen = new Set();
    while (aliases.has(key)) {
      if (seen.has(key) || seen.size >= 7) throw Error('CNAME 出现循环或经过太多次跳转。');
      seen.add(key);
      key = aliases.get(key);
    }
  }
  return encoded;
}

// Wallet binding (ENS-style payment name): a TXT record at _wallet holding
// the payout address. Reuses the Zone contract, and is visible over DNS too.
export const WALLET_HOST = '_wallet';
const WALLET_VALUE = /^0x[0-9a-f]{40}$/i;
export function boundWallet(records) {
  for (const r of records || []) {
    if (r.host !== WALLET_HOST || Number(r.kind) !== 16) continue;
    try {
      const value = toUtf8String(r.data).trim();
      if (WALLET_VALUE.test(value)) return value.toLowerCase();
    } catch {}
  }
  return '';
}
export function splitWalletRows(rows) {
  const rest = [];
  let wallet = '';
  for (const row of rows) {
    if (row.host === WALLET_HOST && row.type === 'TXT' && WALLET_VALUE.test(row.value.trim()))
      wallet = row.value.trim().toLowerCase();
    else rest.push(row);
  }
  return { rows: rest, wallet };
}
export const walletRow = (address) => ({
  host: WALLET_HOST,
  type: 'TXT',
  value: address,
  ttl: '60',
  priority: '0',
});

// A redirect only. The server never requests the owner's destination.
export function gatewayTarget(route, records, domain) {
  if (!route) return '';
  if (route === 'dns') {
    for (const kind of [1, 28]) {
      for (const r of records) {
        if (r.host || Number(r.kind) !== kind) continue;
        const addr = ip.fromByteArray([...getBytes(r.data)]);
        if (addr.range() !== 'unicast' || (kind === 28 && !addr.match(ip.parse('2000::'), 3))) continue;
        return 'http://' + (kind === 28 ? '[' + addr.toString() + ']' : addr.toString()) + '/';
      }
    }
    throw Error('请给 @ 添加公网 A 或 AAAA 记录。');
  }
  if (!/^(ipfs|ipns|ar):\/\//.test(route) || toUtf8Bytes(route).length > 512)
    throw Error('请填写 ipfs://、ipns:// 或 ar:// 地址，最多 512 字节。');
  return targetUrl(route, domain);
}
