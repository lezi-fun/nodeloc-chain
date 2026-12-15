// No public RPC, network keys or real transactions.
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {ethers} = require('ethers');
const ganache = require('ganache');
const compile = require('./compile.cjs');
const {verify, renderPage} = require('./configure.cjs');
const account = ethers.Wallet.createRandom();
let rpc, provider, registrar, resolver, nft, alice, bob, mallory, artifact;

async function deploy(name, ...args) {
  const {abi,bytecode}=artifact[name];
  const instance=await new ethers.ContractFactory(abi,bytecode,alice).deploy(...args);
  return instance.waitForDeployment();
}
async function mine(tx){return (await tx).wait();}
async function register(label, who=alice) {
  const value = await registrar.priceOf(label);
  await mine(registrar.connect(who).registerLoc(label,{value}));
}
async function deposit(ns,label,who=alice) {
  const wallet = await who.getAddress();
  await mine(nft.connect(who).prepare(ns,label));
  const {receiver}=await nft.inspect(ns,label,wallet);
  const method=ns?'transferLoc':'transferIdentity';
  await mine(registrar.connect(who)[method](label,receiver));
  assert.equal((await nft.inspect(ns,label,wallet)).deposited,true);
  return receiver;
}
before(async()=>{
  artifact=compile();
  assert.ok(artifact.NodeLocDomainNFT.runtimeBytes < 24576);
  rpc=ganache.provider({chain:{chainId:20261212,hardfork:'merge'},logging:{quiet:true},
    wallet:{defaultBalance:100000,totalAccounts:4}});
  provider=new ethers.BrowserProvider(rpc,undefined,{cacheTimeout:-1});
  provider.pollingInterval=30;
  [alice,bob,mallory]=await Promise.all([0,1,2].map(i=>provider.getSigner(i)));
  registrar=await deploy('NodeLocRegistrar',alice.address,bob.address,account.address);
  resolver=await deploy('NodeLocResolver',registrar.target);
  nft=await deploy('NodeLocDomainNFT',registrar.target,resolver.target);
});
after(async()=>{if(rpc)await rpc.disconnect();});

test('configuration pins the exact runtime, both V1 addresses and NodeLoc chain', async()=>{
  const config={registrar:registrar.target,contract:resolver.target};
  const check=(target, v1=config, chain=provider)=>verify(chain,target,artifact.NodeLocDomainNFT,v1);
  await check(nft.target);
  await assert.rejects(check(resolver.target),/runtime/);
  await assert.rejects(check(nft.target,{...config,contract:alice.address}),/configuration/);
  await assert.rejects(check(nft.target,config,{getNetwork:async()=>({chainId:1n})}),/chain ID/);
});

test('wallet-bound pending deposit can be returned without minting',async()=>{
  await register('rollback');
  await assert.rejects(nft.connect(bob).prepare.staticCall(1,'rollback'));
  await assert.rejects(nft.finalize.staticCall(1,'rollback'));
  const receiver = await deposit(1,'rollback');
  assert.notEqual(receiver,nft.target);
  assert.equal(await nft.totalSupply(),0n);
  await assert.rejects(nft.connect(bob).finalize.staticCall(1,'rollback'));
  await assert.rejects(nft.connect(bob).recover.staticCall(1,'rollback'));
  await mine(nft.recover(1,'rollback'));
  assert.equal(await registrar.resolveLoc('rollback'),alice.address);
  assert.equal((await nft.inspect(1,'rollback',alice.address)).receiver,ethers.ZeroAddress);
});

test('wrap, keep record, renew, transfer, clear stale links and unwrap',async()=>{
  await register('alice');
  await mine(resolver.setRecord(1,'alice','https://example.org/old'));
  const oldExpiry=await registrar.locExpiry('alice');
  const receiver=await deposit(1,'alice');
  await mine(nft.finalize(1,'alice'));
  const {id,holder}=await nft.inspect(1,'alice',alice.address);
  assert.equal(holder,alice.address);
  assert.equal(await nft.ownerOf(id),alice.address);
  assert.equal(await nft.ownedName(alice.address,0),'alice.loc');
  assert.equal(await nft.supportsInterface('0x80ac58cd'),true);
  const data=JSON.parse(Buffer.from((await nft.tokenURI(id)).split(',')[1],'base64'));
  assert.equal(data.name,'alice.loc');
  assert.match(data.image,/^data:image\/svg\+xml;base64,/);
  assert.equal(await resolver.getRecord(1,'alice'),'https://example.org/old');
  await assert.rejects(nft.connect(bob).setRecord.staticCall(1,'alice','https://example.org/'));
  await assert.rejects(nft.connect(bob).unwrap.staticCall(id));
  await assert.rejects(nft.transferFrom.staticCall(alice.address,receiver,id));
  await mine(nft.renewLoc('alice',{value:await registrar.priceOf('alice')}));
  assert.equal(await registrar.locExpiry('alice'),oldExpiry+365n*86400n);
  await mine(nft['safeTransferFrom(address,address,uint256)'](alice.address,bob.address,id));
  assert.equal((await nft.inspect(1,'alice',bob.address)).holder,bob.address);
  assert.equal(await resolver.getRecord(1,'alice'),'');
  await mine(nft.connect(bob).setRecord(1,'alice','https://example.com/new'));
  assert.equal(await resolver.getRecord(1,'alice'),'https://example.com/new');
  await mine(nft.connect(bob).unwrap(id));
  assert.equal(await registrar.resolveLoc('alice'),bob.address);
  assert.equal(await resolver.getRecord(1,'alice'),'');
  await assert.rejects(nft.ownerOf(id));
});

test('identity and paid names have independent ownership and lifetime',async()=>{
  const label='duo',deadline=BigInt((await provider.getBlock('latest')).timestamp)+3600n;
  const signature=await account.signTypedData({
    name:'NodeLocRegistrar',version:'1',chainId:20261212,verifyingContract:registrar.target
  },{Claim:[{name:'label',type:'string'},{name:'claimant',type:'address'},{name:'deadline',type:'uint256'}]},
  {label,claimant:alice.address,deadline});
  await mine(registrar.claimIdentity(label,deadline,signature));
  await register(label);
  await deposit(0,label);
  await mine(nft.finalize(0,label));
  await deposit(1,label);
  await mine(nft.finalize(1,label));
  const old=(await nft.inspect(1,label,alice.address)).id;
  const permanent=(await nft.inspect(0,label,alice.address)).id;
  assert.notEqual(old,permanent);
  await mine(nft.setRecord(1,label,'https://example.org/old'));
  await rpc.request({method:'evm_increaseTime',params:[366*86400]});
  await rpc.request({method:'evm_mine',params:[]});
  assert.equal(await resolver.getRecord(1,label),'');
  await assert.rejects(nft.transferFrom.staticCall(alice.address,bob.address,old));
  await assert.rejects(nft.setRecord.staticCall(1,label,'https://example.org/'));
  await assert.rejects(nft.expire.staticCall(permanent));
  await register(label,bob);
  assert.equal((await nft.inspect(1,label,alice.address)).holder,bob.address);
  await deposit(1,label,bob);
  await mine(nft.connect(bob).finalize(1,label));
  await assert.rejects(nft.ownerOf(old));
  assert.equal((await nft.inspect(1,label,bob.address)).holder,bob.address);
  assert.equal(await nft.ownerOf(permanent),alice.address);
  await mine(nft.setRecord(0,label,'https://example.org/identity'));
  assert.equal(await resolver.getRecord(0,label),'https://example.org/identity');
  assert.equal(await resolver.getRecord(1,label),'');
});


function openPage(t, options={}) {
  const {JSDOM}=require('jsdom');
  const fs=require('node:fs');
  const path=require('node:path');
  const {TextEncoder,TextDecoder}=require('node:util');
  const page=fs.readFileSync(path.join(__dirname,'../../web/names.html'),'utf8')
    .replace(/var CONTRACT = '[^']*'/,"var CONTRACT = '"+registrar.target.toLowerCase()+"'")
    .replace(/var RESOLVER = '[^']*'/,"var RESOLVER = '"+resolver.target.toLowerCase()+"'");
  const source=options.nft ? renderPage(page,nft.target,{registrar:registrar.target,contract:resolver.target}) : page;
  // Only this test chain is used. No wallet request can reach a network.
  const sent=options.sent || [];
  const dom=new JSDOM(source,{url:'https://example.org/names'+(options.query || '?view=mine'),pretendToBeVisual:true,
    runScripts:'dangerously',beforeParse(w){
      w.TextEncoder=TextEncoder;
      w.TextDecoder=TextDecoder;
      w.HTMLElement.prototype.scrollIntoView=()=>{};
      w.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
      w.HTMLDialogElement.prototype.close=function(){this.open=false;};
      w.fetch=async(url,{body})=>{
        const {method,params}=JSON.parse(body);
        assert.ok(['eth_call','eth_getLogs','eth_getBalance','eth_chainId','eth_blockNumber',
          'eth_getTransactionReceipt'].includes(method));
        if(options.noLogs && method==='eth_getLogs')throw Error('Logs unavailable');
        const result=await rpc.request({method,params});
        return {json:async()=>({result})};
      };
      w.ethereum={isMetaMask:true,on(){},async request({method,params}){
        if(method==='eth_accounts')return [mallory.address];
        if(method==='eth_chainId')return '0x135295c';
        if(method==='eth_call')return options.staleWallet ? '0x'+'0'.repeat(256) : rpc.request({method,params});
        assert.equal(method,'eth_sendTransaction');
        const [tx]=params;
        assert.equal(tx.from, mallory.address.toLowerCase());
        const sentTx=await mallory.sendTransaction(tx);
        sent.push(tx);
        await sentTx.wait();
        return sentTx.hash;
      }};
    }});
  t.after(()=>dom.window.close());
  const $=sel=>dom.window.document.querySelector(sel);
  async function until(check,timeout=12000){
    const end=Date.now()+timeout;
    while(!check()) {
      if(Date.now()>end)throw Error('Timeout: '+check+' / '+['#move-note','#toast','#my-status','#queryResult']
        .map(k=>$(k)?.textContent?.slice(0,180)).join(' / '));
      await new Promise(resolve=>setTimeout(resolve,30));
    }
  }
  return {$,until,sent};
}

test('V1 purchase opens the editor and the direct link works without event logs or NFT',async t=>{
  const {$,until,sent}=openPage(t,{query:'?name=typewriter.loc',noLogs:true});
  await until(()=>$('#registerBtn') && $('#my-status').textContent.includes('列表可能不完整'));
  assert.equal(sent.length,0);
  $('#registerBtn').click();
  await until(()=>$('#recordLocUrl') && $('[data-manage="typewriter.loc"]'));
  assert.equal($('#recordLocUrl').ownerDocument.activeElement,$('#recordLocUrl'));
  assert.equal($('#move').open,false);
  assert.equal($('[data-move]'),null);
  assert.equal(sent[0].to,registrar.target.toLowerCase());
  const target='https://example.org/page';
  $('#recordLocUrl').value=target;
  $('#recordLocUrl').dispatchEvent(new ($('#recordLocUrl').ownerDocument.defaultView.Event)('input'));
  $('#recordLocBtn').click();
  await until(()=>$('#recordLocClear') && $('#toast').textContent.includes('跳转 已确认'));
  assert.equal(sent[1].to,resolver.target.toLowerCase());
  assert.equal(await resolver.getRecord(1,'typewriter'),target);
  const reopened=openPage(t,{query:'?view=mine&name=typewriter.loc',noLogs:true});
  await reopened.until(()=>reopened.$('#recordLocUrl') && reopened.$('[data-manage="typewriter.loc"]'));
  assert.equal(reopened.$('#recordLocUrl').value,target);
  assert.equal(reopened.$('#move').open,false);
  assert.equal(reopened.sent.length,0);
  reopened.$('#recordLocClear').ownerDocument.defaultView.confirm=()=>true;
  reopened.$('#recordLocClear').click();
  await reopened.until(()=>reopened.sent.length===1 && reopened.$('#toast').textContent.includes('清除 typewriter.loc 跳转 已确认'));
  assert.equal(await resolver.getRecord(1,'typewriter'),'');
  await mine(registrar.connect(mallory).transferLoc('typewriter',bob.address));
});

test('My page and wallet use the deployed contracts, with separate consent for every step',async t=>{
  await register('lezi',mallory);
  const options={nft:true,staleWallet:true,sent:[]};
  let {$,until,sent}=openPage(t,options);
  await until(()=>$('#move').open);
  assert.equal($('#move-name').textContent,'lezi.loc');
  $('#move-cancel').click();
  assert.equal(sent.length,0);
  $('#my-refresh').click();
  await until(()=>!$('#my-refresh').disabled);
  assert.equal($('#move').open,false);
  $('[data-move="lezi.loc"]').click();
  assert.equal(sent.length,0);
  $('#move-next').click();
  await until(()=>$('#move-next').textContent==='确认转入域名');
  assert.equal(sent.length,1);
  $('#move-next').click();
  await until(()=>$('#move-note').textContent.includes('接收地址不一致'));
  assert.equal(sent.length,1);
  options.staleWallet=false;
  $('#move-next').click();
  await until(()=>$('#move-next').textContent==='铸造 NFT');
  assert.equal(sent.length,2);
  assert.equal(sent[1].to,registrar.target.toLowerCase());
  assert.equal(registrar.interface.parseTransaction(sent[1]).args[1],await registrar.resolveLoc('lezi'));
  $('#move-cancel').click();
  ({$,until}=openPage(t,options));
  await until(()=>$('#move').open);
  assert.equal($('#move-next').textContent,'铸造 NFT');
  $('#move-next').click();
  await until(()=>!$('#move').open && $('#my-list').textContent.includes('ERC-721'));
  assert.equal(sent.length,3);
  assert.equal((await nft.inspect(1,'lezi',mallory.address)).holder,mallory.address);
  $('[data-manage="lezi.loc"]').click();
  await until(()=>$('#recordLocUrl'));
  $('#recordLocUrl').value='ipns://example.org/index.html';
  $('#recordLocUrl').dispatchEvent(new ($('#recordLocUrl').ownerDocument.defaultView.Event)('input'));
  $('#recordLocBtn').click();
  await until(()=>sent.length===4 && $('#toast').textContent.includes('跳转 已确认') && $('#recordLocClear'));
  assert.equal(sent[3].to,nft.target.toLowerCase());
  assert.equal(await resolver.getRecord(1,'lezi'),'https://dweb.link/ipns/example.org/index.html');
});

async function zoneContract() {
  return new ethers.Contract(await nft.zone(),artifact.NodeLocZone.abi,alice);
}

const apex=['',1,0,120,'0xc0000201'];
const textRecord=['_proof.api',16,0,60,ethers.toUtf8Bytes('节点验证')];
const dnsRows=[
  apex,['api',28,0,60,'0x20010db8000000000000000000000001'],
  ['www',5,0,90,ethers.toUtf8Bytes('api.zonetest.loc')],textRecord,
  ['',15,10,60,ethers.toUtf8Bytes('mail.example.org')]
];
test('register directly to a new vault, edit DNS, renew and reject stale edits', async()=>{
  const z=await zoneContract();
  const value=await registrar.priceOf('zonetest');
  await assert.rejects(nft.registerLocNFT.staticCall('zonetest',{value:value-1n}));
  await mine(nft.registerLocNFT('zonetest',{value}));
  const {holder,id,receiver}=await nft.inspect(1,'zonetest',alice.address);
  assert.equal(holder,alice.address);
  assert.equal(await registrar.resolveLoc('zonetest'),receiver);
  assert.equal(await nft.ownerOf(id),alice.address);
  await assert.rejects(nft.registerLocNFT.staticCall('zonetest',{value}));
  await assert.rejects(z.connect(bob).setPrimary.staticCall(1,'zonetest'));
  await assert.rejects(z.connect(bob).setZone.staticCall(1,'zonetest',0,dnsRows,''));
  await mine(z.setPrimary(1,'zonetest'));
  await mine(z.setZone(1,'zonetest',0,dnsRows,''));
  const zone=await z.zoneFor(1,'zonetest');
  assert.equal(zone.records.length,5);
  assert.equal(zone.records[3].data,ethers.hexlify(textRecord[4]));
  assert.equal(zone.records[4].priority,10n);
  await assert.rejects(z.setZone.staticCall(1,'zonetest',0,[],''),/zone changed/);
  await mine(nft.renewLoc('zonetest',{value}));
  assert.ok((await z.zoneFor(1,'zonetest')).expires>zone.expires);
  assert.deepEqual(Array.from(await z.namesOf([alice.address,bob.address])),['zonetest.loc','']);
  await mine(nft.transferFrom(alice.address,bob.address,id));
  assert.equal(await z.nameOf(alice.address),'');
  assert.equal((await z.zoneFor(1,'zonetest')).records.length,0);
  await mine(nft.connect(bob).transferFrom(bob.address,alice.address,id));
  assert.equal(await z.nameOf(alice.address),'');
  assert.equal((await z.zoneFor(1,'zonetest')).records.length,0);
});

test('V1 and identity names can set primary and zones without migration, with expiry checks', async()=>{
  const z=await zoneContract();
  await register('older');
  await mine(z.setZone(1,'older',0,[apex],''));
  await mine(z.setPrimary(1,'older'));
  assert.equal(await z.nameOf(alice.address),'older.loc');
  await mine(registrar.transferLoc('older',bob.address));
  assert.equal(await z.nameOf(alice.address),'');
  assert.equal((await z.zoneFor(1,'older')).records.length,0);
  await mine(z.connect(bob).setZone(1,'older',1,[textRecord],''));
  await mine(z.connect(bob).setPrimary(1,'older'));
  await mine(z.setZone(0,'duo',0,[apex],''));
  await mine(z.setPrimary(0,'duo'));
  assert.equal(await z.nameOf(alice.address),'duo.nodeloc');
  await rpc.request({method:'evm_increaseTime',params:[366*86400]});
  await rpc.request({method:'evm_mine',params:[]});
  assert.equal(await z.nameOf(bob.address),'');
  await register('older',bob);
  assert.equal((await z.zoneFor(1,'older')).records.length,0);
  assert.equal(await z.nameOf(bob.address),'');
  assert.equal((await z.zoneFor(0,'duo')).records.length,1);
  await mine(z.clearPrimary());
  await mine(z.setZone(0,'duo',1,[],''));
  assert.equal(await z.nameOf(alice.address),'');
  assert.equal((await z.zoneFor(0,'duo')).records.length,0);
});

test('record types, limits and CNAME exclusivity are enforced on chain',async()=>{
  const z=await zoneContract();
  await register('rules');
  const alias=['',5,0,60,ethers.toUtf8Bytes('cdn.example.org')];
  for(const rows of [[apex,apex],[apex,alias],[alias,apex],[['a..b',1,0,60,apex[4]]],
    [['api',1,0,0,apex[4]]],[['',28,0,60,apex[4]]],[['',1,0,60,'0x12']],
    [['',15,0,60,ethers.toUtf8Bytes('https://example.org')]],
    [['',5,0,60,ethers.toUtf8Bytes('rules.loc')]],
    [['',16,0,60,'0x'+'ff'.repeat(2049)]],[apex,['',1,0,30,'0xc0000202']],
    [['',2,0,60,'0x01']],Array(25).fill(apex)]) {
    await assert.rejects(z.setZone.staticCall(1,'rules',0,rows,''));
  }
  assert.equal((await z.zoneFor(1,'rules')).revision,0n);
});

test('Web3 gateway modes and old NFT cleanup never modify the next V1 lease', async()=>{
  const z=await zoneContract();
  const value=await registrar.priceOf('gateway');
  await mine(nft.registerLocNFT('gateway',{value}));
  const {id}=await nft.inspect(1,'gateway',alice.address);
  await assert.rejects(z.setZone.staticCall(1,'gateway',0,[],'dns'),/apex IP/);
  await assert.rejects(z.setZone.staticCall(1,'gateway',0,[],'javascript:bad'),/unsupported/);
  const uri='ipns://example.org/home';
  await mine(z.setZone(1,'gateway',0,[apex],uri));
  assert.equal((await z.zoneFor(1,'gateway')).route,uri);
  await rpc.request({method:'evm_increaseTime',params:[366*86400]});
  await rpc.request({method:'evm_mine',params:[]});
  await register('gateway',bob);
  assert.equal((await z.zoneFor(1,'gateway')).route,'');
  await mine(z.connect(bob).setZone(1,'gateway',1,[apex],'dns'));
  await mine(z.connect(bob).setPrimary(1,'gateway'));
  await mine(nft.expire(id));
  assert.equal((await z.zoneFor(1,'gateway')).route,'dns');
  assert.equal(await z.nameOf(bob.address),'gateway.loc');
});

test('wildcards, SRV, long TXT and private RDATA survive editing, control types cannot be stored',async()=>{
  const z=await zoneContract();
  await register('expanded');
  const blob='0x'+'42'.repeat(2048);
  const srv=['_chat._tcp',33,0,60,'0x0000000501bb03617069046c657a69036c6f6300'];
  const raw=['*.dev',65400,0,30,'0x0123456789abcdef'];
  const rows=[['*',1,0,60,apex[4]],srv,raw,['_domainkey',16,0,60,blob],['',15,0,60,'0x2e']];
  await mine(z.setZone(1,'expanded',0,rows,''));
  const result=await z.zoneFor(1,'expanded');
  assert.deepEqual(result.records.map(x=>Array.from(x, v=>typeof v==='bigint'?Number(v):v)),rows);
  const invalid=[
    ...[0,41,128,249,250,251,252,253,254,255,65535].map(k=>[['',k,0,60,'0xabcd']]),
    [['a.*',1,0,60,apex[4]]],[['*foo',1,0,60,apex[4]]],
    [['',33,0,60,'0x1234']],[['',2,0,60,'0xc00c']],
    [['',257,0,60,'0x000961']],[['',15,1,60,'0x2e']],
    [['',15,0,60,'0x2e'],dnsRows[4]],
    Array.from({length:7},(_,i)=>['r'+i,16,0,60,blob]),
  ];
  for(const records of invalid)await assert.rejects(z.setZone.staticCall(1,'expanded',1,records,''));
  await mine(z.setZone(1,'expanded',1,[srv],''));
  assert.equal((await z.zoneFor(1,'expanded')).records.length,1);
});
