const reserved = new Set([
  'nodeloc',
  'admin',
  'official',
  'support',
  'root',
  'www',
  'api',
  'forum',
  'energy',
  'wallet',
  'help',
  'system',
]);
export function validLabel(name) {
  return /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(name) && !reserved.has(name);
}
export function parseName(raw, gateway = false) {
  const name = raw.trim().toLowerCase();
  const m =
    /^([a-z0-9-]+)(?:\.(loc|nodeloc))?$/.exec(name) ||
    (gateway && /^(?:https?:\/\/)?([a-z0-9-]+)(_nl)?\.nloc\.cc\/?$/.exec(name));
  if (!m || !validLabel(m[1])) return null;
  const identity = m[2] === 'nodeloc' || m[2] === '_nl';
  const label = m[1];
  return {
    label,
    ns: identity ? 0 : 1,
    explicit: !!m[2] || name.includes('.'),
    domain: label + (identity ? '.nodeloc' : '.loc'),
    host: label + (identity ? '_nl.nloc.cc' : '.nloc.cc'),
  };
}
export function gatewayUrl(domain) {
  return 'https://' + parseName(domain).host + '/';
}
export function pointsToSelf(hostname, domain) {
  const host = hostname.toLowerCase().replace(/\.+$/, '');
  return [domain, parseName(domain).host, domain + '.lezi.chat'].includes(host);
}
export function validHome(url) {
  if (
    typeof url !== 'string' ||
    url.length > 512 ||
    !/^https?:\/\/[^/?#]/.test(url) ||
    /[^!-~]|[\\"<>{}|^\x60]/.test(url) ||
    url.split('/')[2].includes('@')
  )
    return false;
  try {
    const parsed = new URL(url);
    return !!parsed.hostname && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
}

export function targetUrl(raw, domain) {
  let url = raw.trim();
  if (!url) throw new Error('请先填写跳转地址。');
  if (/[\u0000-\u001f\u007f\\]/.test(url)) throw new Error('网址不能包含控制字符或反斜杠。');
  let web3 = /^(ipfs|ipns|ar):\/\/([^/?#]+)(.*)$/i.exec(url);
  if (web3) {
    let scheme = web3[1].toLowerCase(),
      key = web3[2],
      path = web3[3];
    let cid = /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|[bB][a-zA-Z2-7]{20,120}|z[1-9A-HJ-NP-Za-km-z]{20,120})$/;
    if (scheme === 'ipfs' && !cid.test(key)) throw new Error('请检查 IPFS 内容标识符（CID）。');
    if (
      scheme === 'ipns' &&
      !cid.test(key) &&
      !/^k[a-z0-9]{20,120}$/i.test(key) &&
      !/^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/.test(key) &&
      !(
        key.length <= 253 &&
        key.includes('.') &&
        key.split('.').every(function (part) {
          return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part);
        })
      )
    )
      throw new Error('请检查 IPNS 名称或 DNSLink 域名。');
    if (scheme === 'ar' && !/^[a-zA-Z0-9_-]{43}$/.test(key))
      throw new Error('Arweave 交易 ID 应为 43 位。');
    if (
      path
        .split(/[?#]/)[0]
        .split('/')
        .some(function (segment) {
          return /^\.{1,2}$/.test(segment.replace(/%2e/gi, '.')) || /%2f|%5c/i.test(segment);
        })
    )
      throw new Error('请使用内容根目录下的有效路径。');
    url = (scheme === 'ar' ? 'https://arweave.net/' : 'https://dweb.link/' + scheme + '/') + key + path;
  }
  if (!/^https?:\/\/[^/?#\s]/i.test(url))
    throw new Error('请输入以 https://、http://、ipfs://、ipns:// 或 ar:// 开头的地址。');
  let parsed;
  try {
    parsed = new URL(url);
  } catch (e) {
    throw new Error('请检查网址的域名和端口。');
  }
  if (parsed.username || parsed.password || url.split('/')[2].includes('@'))
    throw new Error('网址中不能包含账号密码。');
  let host = parsed.hostname.replace(/\.$/, '');
  if (pointsToSelf(host, domain)) throw new Error('跳转目标不能是域名自身。');
  let target = parsed.href.replace(/[<>"{}|^\x60]/g, function (c) {
    return '%' + c.charCodeAt(0).toString(16).toUpperCase();
  });
  if (new TextEncoder().encode(target).length > 512)
    throw new Error('转换后的地址超过 512 字节，请缩短链接。');
  if (!validHome(target)) throw new Error('该地址无法在网关中打开。');
  return target;
}
