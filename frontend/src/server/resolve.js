import { createReader } from '../lib/domains.js';
import { parseName } from '../lib/names.js';
import { boundWallet } from '../lib/zone.js';
import { jsonRpc, REGISTRAR, RESOLVER, NFT, ZERO } from '../lib/network.js';

const reader = createReader(
  (method, args) =>
    jsonRpc(process.env.RPC_URL || 'http://127.0.0.1:8545', method, args, AbortSignal.timeout(8000)),
  (process.env.REGISTRAR_ADDRESS || REGISTRAR).toLowerCase(),
  (process.env.RESOLVER_ADDRESS ?? RESOLVER).toLowerCase(),
  (process.env.DOMAIN_NFT_ADDRESS ?? NFT).toLowerCase(),
);

// ENS-style payment name: xxx.loc / xxx.nodeloc -> payout address.
// Explicit _wallet binding wins; otherwise fall back to the domain holder.
export async function resolveWallet(raw) {
  const parsed = parseName(String(raw || ''));
  if (!parsed || !parsed.explicit) return { error: 'invalid_name' };
  const { ns, label, domain } = parsed;
  const { holder } = await reader.ownership(domain, ZERO);
  if (holder === ZERO) return { name: domain, error: 'not_registered' };
  let bound = '';
  try {
    const zone = await reader.zone('zoneFor', [ns, label]);
    if (zone.holder.toLowerCase() === holder) bound = boundWallet(zone.records);
  } catch {}
  return {
    name: domain,
    address: bound || holder,
    boundAddress: bound || null,
    holder,
    source: bound ? 'bound' : 'holder',
  };
}
