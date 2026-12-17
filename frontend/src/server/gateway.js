import { gatewayTarget } from '../lib/zone.js';
import { createReader } from '../lib/domains.js';
import { jsonRpc, ZERO, REGISTRAR, RESOLVER, NFT } from '../lib/network.js';
import { parseName, validLabel, pointsToSelf, validHome } from '../lib/names.js';

export function fromHost(host) {
  const name = host.split(':')[0].toLowerCase().replace(/\.+$/, '');
  if (['nloc.cc', 'app.nloc.cc', 'www.nloc.cc', 'explorer.nloc.cc', 'browser.nloc.cc', 'rpc.nloc.cc', 'rpc2.nloc.cc', 'localhost', '127.0.0.1'].includes(name)) return '';
  let m = /^([^.]+)_nl\.(?:nloc\.cc|localhost)$/.exec(name);
  if (m) return m[1] + '.nodeloc';
  m = /^([^.]+)\.(loc|nodeloc)(?:\.(?:lezi\.chat|localhost))?$/.exec(name);
  if (m) return m[1] + '.' + m[2];
  m = /^([^.]+)\.(?:nloc\.cc|localhost)$/.exec(name);
  return m ? m[1] + '.loc' : null;
}

const registrar = (process.env.REGISTRAR_ADDRESS || REGISTRAR).toLowerCase();
const resolver = (
  process.env.RESOLVER_ADDRESS ?? (registrar === REGISTRAR ? RESOLVER : '')
).toLowerCase();
const nft = (process.env.DOMAIN_NFT_ADDRESS ?? NFT).toLowerCase();
const reader = createReader(
  (method, args) =>
    jsonRpc(process.env.RPC_URL || 'http://127.0.0.1:8545', method, args, AbortSignal.timeout(8000)),
  registrar,
  resolver,
  nft,
);
const cache = new Map();
async function lookup(domain) {
  const hit = cache.get(domain);
  if (hit?.until > Date.now()) return hit.value;
  const { label, ns } = parseName(domain);
  const [{ holder }, expires] = await Promise.all([
    reader.ownership(domain, ZERO),
    ns ? reader.reg('locExpiry', [label]) : 0,
  ]);
  const expiry = Number(expires);
  let record = '',
    badRoute = false,
    validUntil = expiry;
  if (holder !== ZERO) {
    const config = nft ? await reader.zone('zoneFor', [ns, label]) : null;
    if (config && config.holder.toLowerCase() !== holder) throw Error('Domain changed');
    if (config?.expires) validUntil = Number(config.expires);
    if (config?.route) {
      try {
        record = gatewayTarget(config.route, config.records, domain);
      } catch {
        badRoute = true;
      }
    } else if (resolver) record = await reader.res('getRecord', [ns, label]);
  }
  // The V1 rate table is a display fallback only. Registration always uses the on-chain quote.
  const price =
    holder === ZERO && ns
      ? await reader
          .reg('priceOf', [label])
          .catch(() => BigInt({ 3: 1000, 4: 500 }[label.length] || 100) * 10n ** 18n)
      : null;
  const invalid =
    badRoute || (!!record && (!validHome(record) || pointsToSelf(new URL(record).hostname, domain)));
  const value = {
    holder,
    ns,
    expiry,
    invalid,
    price: price === null ? null : price.toString(),
    target: record && !invalid && holder !== ZERO ? record : null,
  };
  if (cache.size >= 10000) cache.clear();
  cache.set(domain, {
    until: Math.min(Date.now() + 15000, validUntil && holder !== ZERO ? validUntil * 1000 : Infinity),
    value,
  });
  return value;
}
function httpURL(value) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol)) throw Error('Invalid gateway configuration');
  return url;
}
export async function gatewayProps({ req, res }) {
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Cache-Control', 'no-store');
  const domain = fromHost(req.headers.host || '');
  const names = httpURL(process.env.NAMES_URL || 'https://nloc.cc/names');
  const common = {
    names: names.href,
    explorer: httpURL(process.env.EXPLORER_URL || 'https://explorer.nloc.cc').origin,
  };
  function error(code, title, heading, message, button = false) {
    res.statusCode = code;
    return { props: { ...common, title, heading, message, button } };
  }
  if (!['GET', 'HEAD'].includes(req.method)) {
    res.setHeader('Allow', 'GET, HEAD');
    return error(405, '方法不允许', '405', '本网关只支持 GET / HEAD 请求。');
  }
  if (domain === null)
    return error(
      404,
      '无法识别的域名',
      '无法识别的域名',
      '本网关只解析 alice.nloc.cc（alice.loc）/ alice_nl.nloc.cc（alice.nodeloc）形式的域名（alice 换成要访问的名字）。',
      true,
    );
  if (!domain) return { props: { ...common, title: 'nloc.cc', info: true } };
  const label = domain.split('.')[0];
  if (!validLabel(label))
    return error(
      400,
      '域名不合法',
      domain.slice(0, 73),
      '域名不合法：名字须为 3-32 位小写字母、数字或连字符，不能以连字符开头或结尾，保留名不可用。',
      true,
    );
  names.searchParams.set('name', domain);
  try {
    const record = await lookup(domain);
    if (record.target) {
      res.statusCode = 302;
      res.setHeader('Location', record.target);
    }
    return {
      props: {
        ...common,
        ...record,
        title: domain,
        domain,
        label,
        manage: names.href,
        enabled: !!resolver,
        now: Math.floor(Date.now() / 1000),
      },
    };
  } catch {
    return error(502, '暂时无法解析', domain, '暂时无法连接 NodeLoc 链节点查询这个域名，请稍后再试。');
  }
}
