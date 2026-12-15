// Additional IN records use uncompressed wire RDATA. The same field list drives
// both the zone-file input and the editable presentation after an on-chain read.
import ip from 'ipaddr.js';
import { decodeBase64, encodeBase64, getBytes, hexlify, toUtf8Bytes, toUtf8String } from 'ethers';

export const groups = {
  常用: ['A', 'AAAA', 'CNAME', 'TXT', 'MX', 'NS', 'SRV', 'CAA', 'PTR'],
  网站与服务: ['HTTPS', 'SVCB', 'URI', 'NAPTR', 'DNAME', 'SOA'],
  安全与密钥: [
    'TLSA',
    'SSHFP',
    'SMIMEA',
    'DS',
    'DNSKEY',
    'CDS',
    'CDNSKEY',
    'CERT',
    'OPENPGPKEY',
    'DHCID',
    'NSEC3PARAM',
    'ZONEMD',
  ],
  邮件与主机: ['SPF', 'RP', 'HINFO', 'AFSDB', 'KX', 'RT', 'PX', 'MINFO', 'MB', 'MG', 'MR', 'MD', 'MF'],
  网络与标识: [
    'EUI48',
    'EUI64',
    'L32',
    'L64',
    'NID',
    'LP',
    'X25',
    'ISDN',
    'GPOS',
    'NSAP-PTR',
    'TALINK',
    'KEY',
    'DLV',
    'TA',
  ],
  高级: ['TYPE'],
};

// Suggestions only. Other ordinary RR type numbers are accepted too.
export const wireTypes = {
  10: 'NULL',
  11: 'WKS',
  22: 'NSAP',
  24: 'SIG',
  29: 'LOC',
  30: 'NXT',
  31: 'EID',
  32: 'NIMLOC',
  34: 'ATMA',
  38: 'A6',
  40: 'SINK',
  42: 'APL',
  45: 'IPSECKEY',
  46: 'RRSIG',
  47: 'NSEC',
  50: 'NSEC3',
  54: 'DELEGPARAM',
  55: 'HIP',
  56: 'NINFO',
  57: 'RKEY',
  62: 'CSYNC',
  66: 'DSYNC',
  67: 'HHIT',
  68: 'BRID',
  69: 'UNECE',
  70: 'ISO',
  100: 'UINFO',
  101: 'UID',
  102: 'GID',
  103: 'UNSPEC',
  258: 'AVC',
  259: 'DOA',
  260: 'AMTRELAY',
  261: 'RESINFO',
  262: 'WALLET',
  263: 'CLA',
  264: 'IPN',
  265: 'AIDISCA',
  266: 'AIINDEX',
  61440: 'DELEG',
};

// [IANA code, fields, example]. Numeric fields are unsigned and network-order.
const specs = {
  NS: [2, 'name', 'ns1.example.org'],
  MD: [3, 'name', 'mail.example.org'],
  MF: [4, 'name', 'mail.example.org'],
  SOA: [
    6,
    'name name u32 u32 u32 u32 u32',
    'ns1.example.org hostmaster.example.org 1 3600 600 86400 60',
  ],
  MB: [7, 'name', 'mail.example.org'],
  MG: [8, 'name', 'team.example.org'],
  MR: [9, 'name', 'contact.example.org'],
  PTR: [12, 'name', 'host.example.org'],
  HINFO: [13, 'str str', '"x86_64" "Linux"'],
  MINFO: [14, 'name name', 'admin.example.org errors.example.org'],
  RP: [17, 'name name', 'admin.example.org info.example.org'],
  AFSDB: [18, 'u16 name', '1 afs.example.org'],
  X25: [19, 'str', '"311061700956"'],
  ISDN: [20, 'str str?', '"150862028003217" "004"'],
  RT: [21, 'u16 name', '10 relay.example.org'],
  'NSAP-PTR': [23, 'name', 'host.example.org'],
  KEY: [25, 'u16 u8 u8 b64', '256 3 8 AQIDBA=='],
  PX: [26, 'u16 name name', '10 mail.example.org x400.example.org'],
  GPOS: [27, 'str str str', '"121.50" "25.03" "10"'],
  SRV: [33, 'u16 u16 u16 name', '10 5 443 api.example.org'],
  NAPTR: [35, 'u16 u16 str str str name', '100 10 "S" "SIP+D2U" "" _sip._udp.example.org'],
  KX: [36, 'u16 name', '10 kx.example.org'],
  CERT: [37, 'u16 u16 u8 b64', '1 1234 8 AQIDBA=='],
  DNAME: [39, 'name', 'target.example.org'],
  DS: [43, 'u16 u8 u8 hex', '12345 13 2 ' + 'ab'.repeat(32)],
  SSHFP: [44, 'u8 u8 hex', '4 2 ' + 'ab'.repeat(32)],
  DNSKEY: [48, 'u16 u8 u8 b64', '257 3 13 ' + encodeBase64(new Uint8Array(64))],
  DHCID: [49, 'b64', 'AQIDBA=='],
  NSEC3PARAM: [51, 'u8 u8 u16 salt', '1 0 0 -'],
  TLSA: [52, 'u8 u8 u8 hex', '3 1 1 ' + 'ab'.repeat(32)],
  SMIMEA: [53, 'u8 u8 u8 hex', '3 1 1 ' + 'ab'.repeat(32)],
  TALINK: [58, 'name name', 'prev.example.org next.example.org'],
  CDS: [59, 'u16 u8 u8 hex', '12345 13 2 ' + 'ab'.repeat(32)],
  CDNSKEY: [60, 'u16 u8 u8 b64', '257 3 13 ' + encodeBase64(new Uint8Array(64))],
  OPENPGPKEY: [61, 'b64', 'AQIDBA=='],
  ZONEMD: [63, 'u32 u8 u8 hex', '1 1 1 ' + 'ab'.repeat(48)],
  SVCB: [64, 'u16 name params', '1 svc.example.org alpn="h2,h3" port=8443'],
  HTTPS: [65, 'u16 name params', '1 . alpn="h2,h3" port=443'],
  SPF: [99, 'text', 'v=spf1 -all'],
  NID: [104, 'u16 id64', '10 0014:4fff:ff20:ee64'],
  L32: [105, 'u16 ipv4', '10 192.0.2.1'],
  L64: [106, 'u16 id64', '10 2001:0db8:0000:0001'],
  LP: [107, 'u16 name', '10 link.example.org'],
  EUI48: [108, 'eui48', '00-11-22-33-44-55'],
  EUI64: [109, 'eui64', '00-11-22-33-44-55-66-77'],
  URI: [256, 'u16 u16 rest', '10 1 "https://example.org/"'],
  CAA: [257, 'u8 tag rest', '0 issue "letsencrypt.org"'],
  TA: [32768, 'u16 u8 u8 hex', '12345 13 2 ' + 'ab'.repeat(32)],
  DLV: [32769, 'u16 u8 u8 hex', '12345 13 2 ' + 'ab'.repeat(32)],
};
export const kinds = {
  A: 1,
  AAAA: 28,
  CNAME: 5,
  TXT: 16,
  MX: 15,
  ...Object.fromEntries(Object.entries(specs).map(([name, [n]]) => [name, n])),
};
export const byNumber = new Map(Object.entries(kinds).map(([k, n]) => [n, k]));
export const samples = {
  A: 'IPv4 地址',
  AAAA: 'IPv6 地址',
  CNAME: 'cdn.example.com',
  TXT: '验证文本或 DKIM 公钥',
  MX: 'mail.example.com',
  TYPE: '\\# 4 deadbeef',
  ...Object.fromEntries(Object.entries(specs).map(([name, s]) => [name, s[2]])),
};
export const hints = {
  SRV: '优先级 权重 端口 目标域名。主机名示例为 _sip._tcp',
  CAA: '标志 标签 "值"',
  URI: '优先级 权重 "目标地址"',
  HTTPS: '优先级 目标域名 参数。用 . 表示当前主机',
  SVCB: '优先级 目标域名 参数',
  NAPTR: '顺序 优先级 "标志" "服务" "正则" 替换域名',
  SOA: '主服务器 管理邮箱 序列号 刷新 重试 过期 最小 TTL。仅限根域',
  TXT: '单条最多 2048 字节，长文本自动分段。SPF、DKIM、DMARC 请选 TXT',
  SPF: '旧版 SPF 类型。现代邮件系统请使用 TXT',
  MX: '目标填完整域名。拒收邮件时可填 . 并将优先级设为 0',
  TLSA: '用途 选择器 匹配方式 十六进制数据',
  SMIMEA: '用途 选择器 匹配方式 十六进制数据',
  SSHFP: '算法 指纹类型 十六进制指纹',
  DS: '密钥标签 算法 摘要类型 十六进制摘要',
  DNSKEY: '标志 协议 算法 Base64 公钥。仅发布数据，不自动签名',
  TYPE: '填写记录编号和原始十六进制 RDATA，也可使用 RFC 3597 格式。域名不可压缩',
  NS: '仅发布服务器名称，不自动委派解析。',
  DNAME: '将该主机下的所有子域映射到目标域名，主机自身不跳转。',
};

function check(ok, message = '记录值格式有误，请参考示例。') {
  if (!ok) throw Error(message);
}
function number(value, width) {
  check(
    /^\d+$/.test(value) && Number(value) < 256 ** width,
    '需要 0–' + (256 ** width - 1) + ' 范围内的整数。',
  );
  return Array.from(
    { length: width },
    (_, i) => Math.floor(Number(value) / 256 ** (width - i - 1)) % 256,
  );
}
function parseHex(text) {
  const value = text.replace(/\s/g, '').replace(/^0x/i, '');
  check(/^(?:[0-9a-fA-F]{2})+$/.test(value), '请填写完整的十六进制字节。');
  return [...getBytes('0x' + value)];
}
function base64(value) {
  check(/^[A-Za-z0-9+/]+={0,2}$/.test(value) && value.length % 4 !== 1, 'Base64 格式错误。');
  const bytes = decodeBase64(value);
  check(
    encodeBase64(bytes).replace(/=+$/, '') === value.replace(/=+$/, '') &&
      (!value.includes('=') || value.length % 4 === 0),
    'Base64 格式错误。',
  );
  return [...bytes];
}
function counted(bytes) {
  check(bytes.length <= 255, '单个字段最多 255 字节。');
  return [bytes.length, ...bytes];
}
function nameBytes(name) {
  if (name === '.') return [0];
  const labels = name.replace(/\.$/, '').toLowerCase().split('.');
  check(
    labels.every((s) => /^[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?$/.test(s)),
    '目标应为 DNS 名称，请勿填写网址。',
  );
  const out = labels.flatMap((s) => counted([...toUtf8Bytes(s)]));
  check(out.length < 255, '目标域名过长。');
  return [...out, 0];
}
// Tokenize quoted fields, including empty strings and key="value with spaces".
function fields(value) {
  const result = [];
  let part = '',
    quoted = false,
    started = false;
  for (let i = 0; i < value.length; i++) {
    const c = value[i];
    if (!quoted && /\s/.test(c)) {
      if (started) result.push(part);
      part = '';
      started = false;
      continue;
    }
    started = true;
    if (c === '"') quoted = !quoted;
    else if (c === '\\') {
      check(i + 1 < value.length, '转义符后缺少字符。');
      part += value[++i];
    } else part += c;
  }
  check(!quoted, '请补全引号。');
  if (started) result.push(part);
  return result;
}
function address(value, size) {
  check(
    !value.includes('%') &&
      (size === 4 ? ip.IPv4.isValidFourPartDecimal(value) : ip.IPv6.isValid(value)),
    'IP 地址格式错误。',
  );
  return ip.parse(value).toByteArray();
}
function wireField(field, s) {
  if (/^u(8|16|32)$/.test(field)) return number(s, Number(field.slice(1)) / 8);
  switch (field) {
    case 'name':
      return nameBytes(s);
    case 'tag':
      check(/^[a-z0-9]{1,15}$/i.test(s), 'CAA 标签无效。');
      return counted(toUtf8Bytes(s));
    case 'str':
      return counted(toUtf8Bytes(s));
    case 'rest':
      return [...toUtf8Bytes(s)];
    case 'hex':
      return parseHex(s);
    case 'b64':
      return base64(s);
    case 'salt':
      return counted(s === '-' ? [] : parseHex(s));
    case 'ipv4':
      return address(s, 4);
    case 'id64':
      check(/^[\da-f]{4}(:[\da-f]{4}){3}$/i.test(s));
      return parseHex(s.replace(/:/g, ''));
    case 'eui48':
    case 'eui64':
      check(
        /^[\da-f]{2}(-[\da-f]{2})+$/i.test(s) && s.split('-').length === (field === 'eui48' ? 6 : 8),
      );
      return parseHex(s.replace(/-/g, ''));
    default:
      throw Error('未识别字段');
  }
}

const svcKeys = [
  'mandatory',
  'alpn',
  'no-default-alpn',
  'port',
  'ipv4hint',
  'ech',
  'ipv6hint',
  'dohpath',
  'ohttp',
];
function svcKey(k) {
  const index = svcKeys.indexOf(k);
  if (index >= 0) return index;
  check(
    /^key(0|[1-9]\d{0,4})$/.test(k) && Number(k.slice(3)) < 65535,
    '参数名无效，请使用标准名称或 keyNNNN。',
  );
  return Number(k.slice(3));
}
function parameters(values) {
  const entries = new Map();
  let mandatory = [];
  for (const field of values) {
    const [k, ...rest] = field.split('=');
    const key = svcKey(k),
      s = rest.join('='),
      list = s.split(',');
    check(!entries.has(key), '服务参数重复。');
    let bytes;
    if (key === 0) {
      mandatory = list.map(svcKey).sort((a, b) => a - b);
      check(!mandatory.includes(0) && new Set(mandatory).size === list.length, 'mandatory 列表无效。');
      bytes = mandatory.flatMap((n) => number(n, 2));
    } else if (key === 1) {
      check(list.every(Boolean), 'ALPN 列表不能为空。');
      bytes = list.flatMap((v) => counted(toUtf8Bytes(v)));
    } else if (key === 2 || key === 8) {
      check(!s, '该参数不接受值。');
      bytes = [];
    } else if (key === 3) bytes = number(s, 2);
    else if (key === 4 || key === 6) bytes = list.flatMap((v) => address(v, key === 4 ? 4 : 16));
    else if (key === 5) bytes = base64(s);
    else if (key === 7) {
      check(s.includes('{?dns}'), 'dohpath 需要包含 {?dns}。');
      bytes = [...toUtf8Bytes(s)];
    } else bytes = s ? parseHex(s) : [];
    entries.set(key, bytes);
  }
  check(!entries.has(2) || entries.has(1), 'no-default-alpn 需要 alpn。');
  check(
    mandatory.every((k) => entries.has(k)),
    '缺少 mandatory 指定的参数。',
  );
  return [...entries]
    .sort(([a], [b]) => a - b)
    .flatMap(([k, b]) => [...number(k, 2), ...number(b.length, 2), ...b]);
}
export function unknownKind(value) {
  check(/^\d+$/.test(value), '请填写数字类型编号。');
  const n = Number(value);
  check(
    n > 0 && n < 65535 && n !== 41 && n !== 128 && (n < 249 || n > 255),
    '保留、控制或查询类型不能作为记录发布。',
  );
  check(!byNumber.has(n), '请直接选择 ' + byNumber.get(n) + ' 类型。');
  return n;
}
export function encodeRdata(type, value) {
  check(value.length <= 16384, '输入过长。');
  if (type === 'TYPE') {
    const match = /^\\#\s+(\d+)(?:\s+(.*))?$/s.exec(value.trim());
    const bytes = match && !match[2] ? [] : parseHex(match ? match[2] : value);
    if (match) check(bytes.length === Number(match[1]), 'RDATA 实际长度与声明不符。');
    return hexlify(Uint8Array.from(bytes));
  }
  if (type === 'SPF') {
    const s = toUtf8Bytes(value);
    const bytes = [];
    for (let i = 0; i < s.length; i += 255) bytes.push(...counted(s.slice(i, i + 255)));
    check(bytes.length > 0);
    return hexlify(Uint8Array.from(bytes));
  }
  check(Object.hasOwn(specs, type), '不支持的记录类型。');
  const parts = fields(value),
    schema = specs[type][1].split(' ');
  if (type === 'HTTPS' || type === 'SVCB') {
    check(Number(parts[0]) !== 0 || parts.length === 2, '别名模式不能附带服务参数。');
  }
  const bytes = [];
  for (const raw of schema) {
    const field = raw.replace(/\?$/, '');
    if (field === 'params') {
      bytes.push(...parameters(parts.splice(0)));
      continue;
    }
    if (raw.endsWith('?') && !parts.length) continue;
    check(parts.length > 0, '记录值缺少字段。');
    const payload = wireField(
      field,
      field === 'hex' || field === 'b64' ? parts.splice(0).join('') : parts.shift(),
    );
    if (field === 'hex') {
      const sizes = {
        DS: { 1: 20, 2: 32, 3: 32, 4: 48 },
        SSHFP: { 1: 20, 2: 32 },
        TLSA: { 1: 32, 2: 64 },
        ZONEMD: { 1: 48, 2: 64 },
      };
      const expected =
        sizes[{ CDS: 'DS', DLV: 'DS', TA: 'DS', SMIMEA: 'TLSA' }[type] || type]?.[bytes.at(-1)];
      check(!expected || payload.length === expected, '摘要长度应为 ' + expected + ' 字节。');
    }
    if (field === 'rest' && type === 'URI') check(payload.length, 'URI 目标不能为空。');
    bytes.push(...payload);
  }
  check(!parts.length, '字段过多，包含空格的字段请使用双引号。');
  return hexlify(Uint8Array.from(bytes));
}

class Reader {
  constructor(bytes) {
    this.bytes = bytes;
    this.pos = 0;
  }
  get left() {
    return this.bytes.length - this.pos;
  }
  take(n = this.left) {
    check(n <= this.left && n >= 0, '记录长度异常。');
    const start = this.pos;
    this.pos += n;
    return this.bytes.slice(start, this.pos);
  }
  uint(width) {
    return this.take(width).reduce((v, b) => v * 256 + b, 0);
  }
  counted() {
    return this.take(this.uint(1));
  }
  name() {
    const labels = [];
    while (true) {
      const label = this.counted();
      if (!label.length) return labels.join('.') || '.';
      check(label.length <= 63);
      labels.push(toUtf8String(label));
    }
  }
  list(fn) {
    const parts = [];
    while (this.left) parts.push(fn());
    return parts;
  }
  params() {
    const keyName = (key) => svcKeys[key] || 'key' + key;
    return this.list(() => {
      const k = this.uint(2),
        r = new Reader(this.take(this.uint(2)));
      const name = keyName(k);
      let value;
      if (!r.left) return name;
      if (k === 0) value = r.list(() => keyName(r.uint(2))).join(',');
      else if (k === 1) value = JSON.stringify(r.list(() => toUtf8String(r.counted())).join(','));
      else if (k === 3) value = r.uint(2);
      else if (k === 4 || k === 6)
        value = r.list(() => ip.fromByteArray([...r.take(k === 4 ? 4 : 16)]).toString()).join(',');
      else if (k === 5) value = encodeBase64(r.take());
      else if (k === 7) value = JSON.stringify(toUtf8String(r.take()));
      else value = hexlify(r.take());
      return name + '=' + value;
    }).join(' ');
  }
  field(f) {
    if (/^u(8|16|32)$/.test(f)) return this.uint(Number(f.slice(1)) / 8);
    switch (f) {
      case 'name':
        return this.name();
      case 'params':
        return this.params();
      case 'str':
        return JSON.stringify(toUtf8String(this.counted()));
      case 'tag':
        return toUtf8String(this.counted());
      case 'rest':
        return JSON.stringify(toUtf8String(this.take()));
      case 'hex':
        return hexlify(this.take()).slice(2);
      case 'b64':
        return encodeBase64(this.take());
      case 'salt':
        return hexlify(this.counted()).slice(2) || '-';
      case 'ipv4':
        return ip.fromByteArray([...this.take(4)]).toString();
      case 'id64':
        return hexlify(this.take(8)).slice(2).match(/.{4}/g).join(':');
      case 'eui48':
      case 'eui64':
        return hexlify(this.take(f === 'eui48' ? 6 : 8))
          .slice(2)
          .match(/../g)
          .join('-');
      case 'text':
        return toUtf8String(Uint8Array.from(this.list(() => [...this.counted()]).flat()));
      default:
        throw Error('未识别字段');
    }
  }
}

export function rawValue(data) {
  const bytes = getBytes(data);
  return ('\\# ' + bytes.length + ' ' + hexlify(bytes).slice(2)).trimEnd();
}
export function decodeRdata(type, data) {
  if (type === 'TYPE') return rawValue(data);
  const reader = new Reader(getBytes(data));
  const fields = [];
  for (const field of specs[type][1].split(' ')) {
    if (field.endsWith('?') && !reader.left) continue;
    const value = reader.field(field.replace(/\?$/, ''));
    if (value !== '') fields.push(value);
  }
  check(!reader.left);
  const result = fields.join(' ');
  // Never silently rewrite non-canonical bytes during an unrelated edit.
  check(encodeRdata(type, result) === hexlify(data));
  return result;
}
