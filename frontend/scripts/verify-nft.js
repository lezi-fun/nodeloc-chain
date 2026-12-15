import { createRequire } from 'node:module';
import { JsonRpcProvider, getAddress } from 'ethers';
import { NFT, REGISTRAR, RESOLVER, CHAIN } from '../src/lib/network.js';

// Reuse the legacy release check without generating or reading web/names.html.
export async function verifyDeployment(provider, artifact) {
  const require = createRequire(import.meta.url);
  const { verify } = require('../../contracts/domain-nft/configure.cjs');
  const compiled = artifact ?? require('../../contracts/domain-nft/compile.cjs')().NodeLocDomainNFT;
  return verify(provider, getAddress(NFT), compiled, { registrar: REGISTRAR, contract: RESOLVER });
}

export async function checkBuild() {
  if (!NFT) return;
  if (process.env.DOMAIN_NFT_ADDRESS != null && process.env.DOMAIN_NFT_ADDRESS.toLowerCase() !== NFT)
    throw Error('Gateway and frontend NFT addresses differ');
  const provider = new JsonRpcProvider(
    process.env.RPC_URL || process.env.NEXT_PUBLIC_RPC_URL || CHAIN.rpcUrls[0],
  );
  try {
    await verifyDeployment(provider);
  } finally {
    provider.destroy();
  }
}
