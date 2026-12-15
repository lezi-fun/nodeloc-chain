import { createReader } from '../lib/domains.js';
import { ADDRESS, REGISTRAR, RESOLVER, NFT, ZERO, jsonRpc } from '../lib/network.js';
import { parseName } from '../lib/names.js';

const request = (method, params) =>
  jsonRpc(process.env.RPC_URL || 'http://127.0.0.1:8545', method, params, AbortSignal.timeout(2200));
const nft = (process.env.DOMAIN_NFT_ADDRESS ?? NFT).toLowerCase();
const reader = createReader(
  request,
  (process.env.REGISTRAR_ADDRESS || REGISTRAR).toLowerCase(),
  (process.env.RESOLVER_ADDRESS ?? RESOLVER).toLowerCase(),
  nft,
);

export async function searchOwner(name) {
  const { holder } = await reader.ownership(name);
  if (holder === ZERO) return null;
  if (nft && (await reader.token('isVault', [holder]))) return null;
  return holder;
}

// nameOf checks forward ownership at the same block. Never replace an address
// with unverified user text, or make the explorer depend on DNS availability.
export async function primaryNames(view) {
  if (!nft) return {};
  const addresses = new Set();
  const add = (a) => {
    if (ADDRESS.test(a) && addresses.size < 100) addresses.add(a.toLowerCase());
  };
  add(view.address);
  for (const row of [
    view.b,
    view.t,
    ...(view.rows || []),
    ...(view.blocks || []),
    ...(view.txs || []),
  ]) {
    if (!row) continue;
    [row.miner, row.from_addr, row.to_addr, row.contract_address].forEach(add);
  }
  if (!addresses.size) return {};
  const list = [...addresses],
    names = {};
  try {
    const values = await reader.zone('namesOf', [list]);
    for (const [i, value] of values.entries()) {
      if (value && parseName(value)?.domain === value && i < list.length) names[list[i]] = value;
    }
  } catch {
    return {};
  }
  return names;
}
