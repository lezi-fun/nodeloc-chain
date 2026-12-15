import { Interface, zeroPadValue } from 'ethers';
import { rpc, ADDRESS, CHAIN_ID, ZERO, REGISTRAR, RESOLVER, NFT } from './network.js';
import { parseName, validLabel } from './names.js';

export const registrar = new Interface([
  'function resolveIdentity(string) view returns(address)',
  'function resolveLoc(string) view returns(address)',
  'function locExpiry(string) view returns(uint64)',
  'function priceOf(string) view returns(uint256)',
  'function claimSigner() view returns(address)',
  'function transferIdentity(string,address)',
  'function transferLoc(string,address)',
  'function registerLoc(string) payable',
  'function renewLoc(string) payable',
  'function claimIdentity(string,uint256,bytes)',
  'event Transferred(bool isIdentity,string label,address indexed from,address indexed to)',
  'event IdentityClaimed(string label,address indexed holder)',
  'event LocRegistered(string label,address indexed holder,uint256 price,uint64 expires)',
]);
export const resolver = new Interface([
  'function registrar() view returns(address)',
  'function getRecord(uint8,string) view returns(string)',
  'function setRecord(uint8,string,string)',
]);
const dnsTuple = '(string host,uint16 kind,uint16 priority,uint32 ttl,bytes data)[]';
export const zoneABI = new Interface([
  'function source() view returns(address)',
  'function zoneFor(uint8,string) view returns(address holder,uint64 expires,uint256 revision,' +
    dnsTuple +
    ' records,string route)',
  'function setZone(uint8,string,uint256,' + dnsTuple + ',string)',
  'function nameOf(address) view returns(string)',
  'function namesOf(address[]) view returns(string[])',
  'function setPrimary(uint8,string)',
  'function clearPrimary()',
]);
export const wrapper = new Interface([
  'function zone() view returns(address)',
  'function registerLocNFT(string) payable',
  'function registrar() view returns(address)',
  'function resolver() view returns(address)',
  'function inspect(uint8,string,address) view returns(address holder,uint256 id,address receiver,bool deposited)',
  'function isVault(address) view returns(bool)',
  'function controller() view returns(address)',
  'function ownedName(address,uint256) view returns(string)',
  'function balanceOf(address) view returns(uint256)',
  'function prepare(uint8,string)',
  'function finalize(uint8,string)',
  'function recover(uint8,string)',
  'function unwrap(uint256)',
  'function safeTransferFrom(address,address,uint256)',
  'function renewLoc(string) payable',
  'function setRecord(uint8,string,string)',
]);
export async function read(transport, abi, to, method, args = []) {
  const out = await transport('eth_call', [
    { to, data: abi.encodeFunctionData(method, args) },
    'latest',
  ]);
  const result = abi.decodeFunctionResult(method, out);
  return result.length === 1 ? result[0] : result;
}
export function createReader(transport = rpc, r = REGISTRAR, s = RESOLVER, nft = NFT) {
  const reg = (method, args) => read(transport, registrar, r, method, args);
  const res = (method, args) => read(transport, resolver, s, method, args);
  const token = (method, args) => read(transport, wrapper, nft, method, args);
  let verified;
  async function check() {
    if (!nft || !ADDRESS.test(nft) || nft === ZERO) throw Error('尚未启用 NFT 迁移。');
    if (!verified) {
      verified = Promise.all([transport('eth_chainId', []), token('registrar'), token('resolver')])
        .then(([chain, a, b]) => {
          if (Number(chain) !== CHAIN_ID || a.toLowerCase() !== r || b.toLowerCase() !== s)
            throw Error('NFT 合约、旧合约或网络不匹配，已停止迁移。');
        })
        .catch((err) => {
          verified = null;
          throw err;
        });
    }
    await verified;
  }
  let linked;
  async function zoneAddress() {
    await check();
    if (!linked)
      linked = token('zone')
        .then(async (value) => {
          const address = value.toLowerCase();
          if (
            !ADDRESS.test(address) ||
            address === ZERO ||
            (await read(transport, zoneABI, address, 'source')).toLowerCase() !== nft
          )
            throw Error('DNS 合约绑定不匹配。');
          return address;
        })
        .catch((err) => {
          linked = null;
          throw err;
        });
    return linked;
  }
  async function zone(method, args) {
    return read(transport, zoneABI, await zoneAddress(), method, args);
  }
  async function ownership(name, user = ZERO) {
    const { ns, label } = parseName(name);
    if (!nft)
      return {
        holder: (await reg(ns ? 'resolveLoc' : 'resolveIdentity', [label])).toLowerCase(),
        id: 0n,
        receiver: ZERO,
        deposited: false,
      };
    await check();
    const [holder, id, receiver, deposited] = await token('inspect', [ns, label, user || ZERO]);
    return { holder: holder.toLowerCase(), id, receiver: receiver.toLowerCase(), deposited };
  }
  async function lookup(name, user) {
    const domain = parseName(name),
      { ns, label } = domain;
    const [state, expiry, price, record] = await Promise.all([
      ownership(name, user),
      ns ? reg('locExpiry', [label]) : 0,
      ns ? reg('priceOf', [label]).catch(() => null) : 0n,
      s ? res('getRecord', [ns, label]).catch(() => null) : null,
    ]);
    const route =
      nft && state.holder !== ZERO && !state.deposited
        ? await zone('zoneFor', [ns, label])
            .then((z) => z.route)
            .catch(() => null)
        : '';
    return { ...domain, ...state, expiry: Number(expiry), price, record, route };
  }
  async function scan(owner, cursor, signal) {
    let end = cursor ?? Number(await transport('eth_blockNumber', [])),
      step = 10000,
      partial = false;
    const names = new Set();
    if (!Number.isSafeInteger(end) || end < 0) throw Error('区块高度异常');
    const topic = (name) => registrar.getEvent(name).topicHash;
    const who = zeroPadValue(owner, 32).toLowerCase();
    const filters = [
      [[topic('IdentityClaimed'), topic('LocRegistered')], who],
      [topic('Transferred'), null, who],
    ];
    for (let page = 0; end >= 0 && page < 10; page++) {
      signal?.throwIfAborted();
      const start = Math.max(0, end - step + 1);
      let batches;
      try {
        batches = await Promise.all(
          filters.map((topics) =>
            transport('eth_getLogs', [
              {
                address: r,
                topics,
                fromBlock: '0x' + start.toString(16),
                toBlock: '0x' + end.toString(16),
              },
            ]),
          ),
        );
      } catch (err) {
        if (step > 1000 && /range|blocks|limit|too many/i.test(err.message)) {
          step = 1000;
          continue;
        }
        partial = true;
        end = -1;
        break;
      }
      if (!batches.every(Array.isArray)) {
        partial = true;
        end = -1;
        break;
      }
      for (const log of batches.flat()) {
        if (!log || log.removed || log.address?.toLowerCase() !== r) continue;
        try {
          const event = registrar.parseLog(log);
          const { label, to, holder, isIdentity } = event.args;
          if ((to || holder).toLowerCase() !== owner || !validLabel(label)) continue;
          names.add(label + (event.name === 'IdentityClaimed' || isIdentity ? '.nodeloc' : '.loc'));
        } catch {
          partial = true;
        }
      }
      end = start - 1;
    }
    if (nft) {
      await check();
      const count = Number(await token('balanceOf', [owner]));
      if (!Number.isSafeInteger(count)) throw Error('NFT 数量异常');
      for (let i = 0; i < count; i += 4) {
        signal?.throwIfAborted();
        const batch = await Promise.all(
          Array.from({ length: Math.min(4, count - i) }, (_, j) => token('ownedName', [owner, i + j])),
        );
        for (const name of batch) if (parseName(name)?.domain === name) names.add(name);
      }
    }
    return { names, partial, cursor: end < 0 ? null : end };
  }
  return { reg, res, token, lookup, ownership, scan, check, zone, zoneAddress };
}
export const domains = createReader();

export function typedVoucher(label, claimant, deadline) {
  return {
    types: {
      EIP712Domain: [
        ['name', 'string'],
        ['version', 'string'],
        ['chainId', 'uint256'],
        ['verifyingContract', 'address'],
      ].map(([name, type]) => ({ name, type })),
      Claim: [
        { name: 'label', type: 'string' },
        { name: 'claimant', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    domain: { name: 'NodeLocRegistrar', version: '1', chainId: CHAIN_ID, verifyingContract: REGISTRAR },
    primaryType: 'Claim',
    message: { label, claimant, deadline },
  };
}

export function voucher(text, label, owner) {
  let v;
  try {
    v = JSON.parse(text);
  } catch {
    v = {
      signature: text.match(/0x[0-9a-fA-F]{130}/)?.[0],
      deadline: text.replace(/0x[0-9a-fA-F]+/g, ' ').match(/\d{9,}/)?.[0],
    };
  }
  if (!/^0x[0-9a-f]{130}$/i.test(v?.signature) || !Number.isSafeInteger(Number(v.deadline)))
    throw Error('凭证中的签名、地址或到期时间格式错误。');
  if (v.label && parseName(String(v.label))?.label !== label) throw Error('凭证和当前域名不一致。');
  if (v.claimant && String(v.claimant).toLowerCase() !== owner)
    throw Error('凭证与当前钱包不一致，请切换到认领账户。');
  if (
    (v.chainId && Number(v.chainId) !== CHAIN_ID) ||
    (v.contract && String(v.contract).toLowerCase() !== REGISTRAR)
  )
    throw Error('凭证网络或合约不匹配。');
  if (Number(v.deadline) * 1000 < Date.now()) throw Error('凭证已过期，请管理员重新签发。');
  return [label, BigInt(v.deadline), v.signature];
}
