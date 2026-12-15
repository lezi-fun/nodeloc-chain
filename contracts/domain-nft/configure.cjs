// Read-only. Produce a separate copy of /names only for this exact deployment.
const fs = require('node:fs');
const path = require('node:path');
const {Contract, JsonRpcProvider, getAddress, zeroPadValue} = require('ethers');
const compile = require('./compile.cjs');
const deployment = require('../deployment-resolver.json');

async function verify(provider, address, artifact, v1) {
  if ((await provider.getNetwork()).chainId !== 20261212n) throw Error('Wrong NodeLoc chain ID');
  const values = {registrar:getAddress(v1.registrar), resolver:getAddress(v1.contract)};
  let expected = artifact.runtime;
  for (const field of Object.keys(values)) {
    const refs = artifact.immutables[field];
    if (!refs?.length) throw Error('Missing compiler references for ' + field);
    for (const {start, length} of refs) {
      const offset = 2 + start * 2;
      expected = expected.slice(0, offset) + zeroPadValue(values[field], length).slice(2)
        + expected.slice(offset + length * 2);
    }
  }
  if ((await provider.getCode(address)).toLowerCase() !== expected.toLowerCase()) {
    throw Error('Unexpected runtime bytecode or V1 configuration');
  }
  const nft = new Contract(address, artifact.abi, provider);
  if (await nft.registrar() !== values.registrar || await nft.resolver() !== values.resolver ||
      !await nft.supportsInterface('0x80ac58cd') || !await nft.supportsInterface('0x780e9d63')) {
    throw Error('Incorrect domain contract interfaces');
  }
  const zone = new Contract(await nft.zone(), artifact.zone.abi, provider);
  if ((await provider.getCode(zone.target)).toLowerCase() !== artifact.zone.runtime.toLowerCase() ||
      await zone.source() !== getAddress(address)) throw Error('Unexpected DNS zone code or binding');
  return zone.target;
}

function renderPage(source, address, v1) {
  const marker = "var NFT = '';";
  if (source.split(marker).length !== 2 ||
      !source.includes("var CONTRACT = '" + v1.registrar.toLowerCase() + "';") ||
      !source.includes("var RESOLVER = '" + v1.contract.toLowerCase() + "';") ||
      !source.includes('var CHAIN_ID = 20261212;')) throw Error('Unexpected /names configuration');
  return source.replace(marker, "var NFT = '" + getAddress(address).toLowerCase() + "';");
}

async function main() {
  const address = getAddress(process.argv[2] || process.env.DOMAIN_NFT_ADDRESS || '');
  const artifact = compile().NodeLocDomainNFT;
  const provider = new JsonRpcProvider(process.env.RPC_URL || 'https://rpc.nloc.cc');
  try {
    const zone = await verify(provider, address, artifact, deployment);
    console.log('Verified DNS zone', zone);
    const source = fs.readFileSync(path.join(__dirname, '../../web/names.html'), 'utf8');
    const page = renderPage(source, address, deployment);
    fs.mkdirSync(path.join(__dirname,'build'), {recursive:true});
    fs.writeFileSync(path.join(__dirname,'build/names.html'), page);
    console.log('Verified', address, 'and wrote build/names.html');
  } finally {
    provider.destroy();
  }
}
module.exports = {verify, renderPage};
if (require.main === module) main().catch(err => {console.error(err.message); process.exitCode = 1;});
