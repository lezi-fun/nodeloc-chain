export const CHAIN_ID = 20261212;
export const EXPLORER = process.env.NEXT_PUBLIC_EXPLORER_URL || 'https://explorer.nloc.cc';
export const CHAIN = {
  chainId: '0x135295c',
  chainName: 'NodeLoc',
  nativeCurrency: { name: 'NLOC', symbol: 'NLOC', decimals: 18 },
  rpcUrls: ['https://rpc.nloc.cc'],
  blockExplorerUrls: ['https://explorer.nloc.cc'],
  iconUrls: ['https://nloc.cc/icon.png'],
};
export const ADDRESS = /^0x[0-9a-f]{40}$/i;
export const HASH = /^0x[0-9a-f]{64}$/i;
export const ZERO = '0x' + '0'.repeat(40);
export const REGISTRAR =
  process.env.NEXT_PUBLIC_REGISTRAR_ADDRESS?.toLowerCase() ||
  '0xbbb6ced77842c01a820cc04c698723166ca3889c';
export const RESOLVER =
  process.env.NEXT_PUBLIC_RESOLVER_ADDRESS?.toLowerCase() ||
  '0x10f01e288c4bbb4937b048cdc114df23b720aa8b';
export const NFT = (process.env.NEXT_PUBLIC_DOMAIN_NFT_ADDRESS || '').toLowerCase();

let seq = 0;
export async function jsonRpc(url, method, params = [], signal) {
  const res = await fetch(url, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
    signal: signal || AbortSignal.timeout(12000),
  });
  if (!res.ok) throw Error('RPC HTTP ' + res.status);
  const data = await res.json();
  if (data.error || !('result' in data))
    throw Error(data.error?.message || '节点暂未返回结果，请重试。');
  return data.result;
}

export const rpc = (method, params) =>
  jsonRpc(process.env.NEXT_PUBLIC_RPC_URL || CHAIN.rpcUrls[0], method, params);
export const brief = (s) => s.slice(0, 6) + '…' + s.slice(-4);

export async function request(p, method, params = []) {
  if (p.request) return p.request({ method, params });
  return new Promise((resolve, reject) => {
    (p.sendAsync || p.send).call(p, { jsonrpc: '2.0', id: ++seq, method, params }, (err, res) => {
      if (err || res?.error) reject(err || res.error);
      else resolve(res?.result);
    });
  });
}

export async function switchNetwork(p) {
  const select = () => request(p, 'wallet_switchEthereumChain', [{ chainId: CHAIN.chainId }]);
  try {
    await select();
  } catch (err) {
    if (err.code !== 4902 && !/not added|unrecognized/i.test(err.message)) throw err;
    await request(p, 'wallet_addEthereumChain', [CHAIN]);
    await select();
  }
}

// EIP-747: ask the wallet to track a domain NFT. Returns false when the
// wallet does not support ERC721 watchAsset (caller shows manual info).
export async function watchNFT(p, tokenId) {
  if (!p || !NFT || tokenId == null) return false;
  try {
    return (
      (await request(p, 'wallet_watchAsset', {
        type: 'ERC721',
        options: { address: NFT, tokenId: String(tokenId) },
      })) === true
    );
  } catch {
    return false;
  }
}
export const watchHint = (tokenId) =>
  '钱包未自动添加，可在钱包 NFT 页手动添加：合约 ' + NFT + '，Token ID ' + tokenId + '。';
