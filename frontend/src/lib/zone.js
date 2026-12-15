import ip from 'ipaddr.js';
import { getBytes, hexlify, toUtf8Bytes, toUtf8String } from 'ethers';
import { targetUrl } from './names.js';

export const kinds = { A: 1, AAAA: 28, CNAME: 5, TXT: 16, MX: 15 };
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
        (label) =>
          !/^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(label) || (!relative && label.includes('_')),
      )
  )
    throw Error(
      relative
        ? '请输入相对主机名，例如 @、blog 或 api.dev。'
        : '目标应为完整域名，例如 mail.example.org。',
    );
  return value;
}

export function decodeRows(records) {
  return records.map((r) => {
    const type = Object.keys(kinds).find((key) => kinds[key] === Number(r.kind));
    if (!type) throw Error('未知记录类型');
    const value = isAddress(type)
      ? ip.fromByteArray([...getBytes(r.data)]).toString()
      : toUtf8String(r.data);
    return { host: r.host || '@', type, ttl: String(r.ttl), priority: String(r.priority), value };
  });
}

export function encodeRows(rows, domain) {
  if (rows.length > 24) throw Error('每个域名最多保存 24 条记录。');
  const hosts = new Map(),
    aliases = new Map();
  const encoded = rows.map((row, i) => {
    try {
      const host = dnsName(row.host, true);
      const full = host ? host + '.' + domain : domain;
      if (full.length > 253 || host === domain || host.endsWith('.' + domain))
        throw Error('主机只需填写子域名前缀。');
      const { type } = row,
        kind = kinds[type];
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
      if (isAddress(type)) {
        const value = row.value.trim();
        if (
          value.includes('%') ||
          !(type === 'A' ? ip.IPv4.isValidFourPartDecimal(value) : ip.IPv6.isValid(value))
        )
          throw Error(type === 'A' ? '请输入 IPv4 地址。' : '请输入 IPv6 地址。');
        data = hexlify(Uint8Array.from(ip.parse(value).toByteArray()));
      } else if (type === 'TXT') {
        const bytes = toUtf8Bytes(row.value);
        if (!bytes.length || bytes.length > 255) throw Error('TXT 内容须为 1–255 字节。');
        data = hexlify(bytes);
      } else if (type === 'CNAME' || type === 'MX') {
        const target = dnsName(row.value, false);
        if (type === 'CNAME') aliases.set(full, target);
        data = hexlify(toUtf8Bytes(target));
      } else throw Error('不支持的类型。');
      const siblings = hosts.get(host) || [];
      for (const r of siblings) {
        if (kind === 5 || r.kind === 5) throw Error('同一主机的 CNAME 不能与其他记录并存。');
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
