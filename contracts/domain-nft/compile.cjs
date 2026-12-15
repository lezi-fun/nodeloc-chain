const fs = require('node:fs');
const path = require('node:path');
const solc = require('solc');
const {AbiCoder} = require('ethers');
const deployment = require('../deployment-resolver.json');

function compile() {
  const sources = {};
  for (const file of ['NodeLocZone.sol', 'NodeLocDomainNFT.sol', '../NodeLocRegistrar.sol', '../NodeLocResolver.sol']) {
    sources[path.basename(file)] = {content: fs.readFileSync(path.join(__dirname, file), 'utf8')};
  }
  const settings = {
    optimizer: {enabled: true, runs: 200},
    evmVersion: 'paris',
    outputSelection: {'*': {'*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object',
      'evm.deployedBytecode.immutableReferences']}, 'NodeLocDomainNFT.sol': {'': ['ast']}}
  };
  const output = JSON.parse(solc.compile(JSON.stringify({language: 'Solidity', sources, settings}), {
    import(file) {
      if (!file.startsWith('@openzeppelin/contracts/')) return {error: 'Unexpected import: ' + file};
      return {contents: fs.readFileSync(require.resolve(file), 'utf8')};
    }
  }));
  for (const err of output.errors || []) {
    if (err.severity === 'error') throw new Error(err.formattedMessage);
    console.warn(err.formattedMessage);
  }
  const result = {};
  for (const name of ['NodeLocRegistrar','NodeLocResolver','NodeLocZone','NodeLocDomainNFT']) {
    const {abi,evm} = output.contracts[name+'.sol'][name];
    result[name] = {abi,bytecode:'0x'+evm.bytecode.object, runtimeBytes:evm.deployedBytecode.object.length / 2};
    if (name === 'NodeLocZone') result[name].runtime = '0x' + evm.deployedBytecode.object;
    if (name === 'NodeLocDomainNFT') {
      const ast = output.sources[name+'.sol'].ast.nodes.find(n => n.name === name);
      result[name].runtime = '0x' + evm.deployedBytecode.object;
      result[name].immutables = {};
      for (const [id, refs] of Object.entries(evm.deployedBytecode.immutableReferences)) {
        const field = ast.nodes.find(n => n.id === Number(id));
        result[name].immutables[field.name] = refs;
      }
    }
  }
  result.NodeLocDomainNFT.zone = result.NodeLocZone;
  return result;
}

module.exports = compile;
if (require.main === module) {
  const {NodeLocDomainNFT: nft} = compile();
  const dir = path.join(__dirname,'build');
  fs.mkdirSync(dir, {recursive:true});
  fs.writeFileSync(path.join(dir, 'NodeLocDomainNFT.json'), JSON.stringify(nft, null, 2));
  fs.writeFileSync(path.join(dir, 'NodeLocZone.json'), JSON.stringify(nft.zone, null, 2));
  const args = AbiCoder.defaultAbiCoder().encode(['address','address'], [deployment.registrar, deployment.contract]);
  const unsigned = {chainId:20261212, value:'0x0', data:nft.bytecode + args.slice(2)};
  fs.writeFileSync(path.join(dir, 'deployment.json'), JSON.stringify(unsigned, null, 2));
  console.log('Solidity', solc.version(), 'Paris, deployed bytes:', nft.runtimeBytes);
}
