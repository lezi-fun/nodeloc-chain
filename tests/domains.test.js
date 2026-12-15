// Run from the repository with node --test tests/domains.test.js.
// Exercise the actual inline page scripts without a network or a wallet extension.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const owner = '0x' + 'a'.repeat(40);
const other = '0x' + 'b'.repeat(40);
const word = n => BigInt(n).toString(16).padStart(64, '0');
const abiString = text => word(Buffer.byteLength(text)) +
  Buffer.from(text).toString('hex').padEnd(Math.ceil(Buffer.byteLength(text) / 32)*64, '0');
const script = name => fs.readFileSync(path.join(__dirname, '../web', name+'.html'), 'utf8')
  .split('<script>')[1].split('</script>')[0];

function fixture(storage = new Map()) {
  const els = new Map();
  function element(id) {
    if (!els.has(id)) els.set(id, {
      dataset:{}, classList:{add(){},remove(){},toggle(){}}, style:{removeProperty(){}},
      setAttribute(){}, addEventListener(type, fn){this[type] = fn;},
      appendChild(){}, remove(){}, focus(){}, scrollIntoView(){}, querySelector(){return null;},
    });
    return els.get(id);
  }
  const context = vm.createContext({
    TextEncoder, TextDecoder, URL, URLSearchParams, Event,
    location:{protocol:'https:',host:'nloc.cc',search:''},
    localStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},
    document:{getElementById:element,createElement:()=>element(Symbol()),createTextNode:x=>x,
      querySelector:element,addEventListener(){}},
    window:{addEventListener(){},dispatchEvent(){}},matchMedia:()=>({matches:true}),
    setTimeout(){},clearTimeout(){},
    fetch:async(url,{body})=>({json:async()=>({result:JSON.parse(body).method==='eth_getLogs' ? [] : '0x'+word(0)})})
  });
  // Expose functions in the isolated test context only.
  const src = script('names').replace(/\}\)\(\);\s*$/, 'globalThis.api={quickDomain, gatewayUrl, targetUrl, decodeString, eventDomain, restoreWallet,'+
    ' addWalletButton, clearAccount, get account(){return account;}, CONTRACT, claimedTopic, registeredTopic,'+
    ' transferTopic, callData, query, sendTx, get currentLabel(){return currentLabel;},'+
    ' setRPC(fn){rpc=fn;},loadOwned,owned};})();');
  vm.runInContext(script('index').split('  const form =')[0].split('(function () {')[1] + '\n' + src, context);
  return {a:context.api,element};
}

function wallet(address, allowed=true) {
  return {
    calls:[],events:{},on(type,fn){this.events[type]=fn;},
    async request({method,params}){
      this.calls.push(method);
      if (method==='eth_chainId') return '0x135295c';
      if (method==='eth_accounts') return allowed?[address]:[];
      if (method==='eth_requestAccounts') return [address];
      if (method==='eth_sendTransaction') {this.sent=params[0];return '0x'+'1'.repeat(64);}
      throw Error(method);
    }
  };
}

test('homepage accepts only NodeLoc names or gateway hosts, preserving the namespace',()=>{
  const {a}=fixture();
  for (const [input,host] of [['  ALIce  ','alice.nloc.cc'],['alice.loc','alice.nloc.cc'],
    ['alice.nodeloc','alice_nl.nloc.cc'],['https://alice_nl.nloc.cc/','alice_nl.nloc.cc'],
    ['alice-nl.loc','alice-nl.nloc.cc']]) {
    const result=a.quickDomain(input);
    assert.equal(result.host,host);
    assert.equal(a.gatewayUrl(result.name),'https://'+host+'/');
  }
  for(const s of ['ab','www','alice-.loc','alice.loc.evil','https://evil.org','user@site.loc','a'.repeat(33)]) {
    assert.equal(a.quickDomain(s),null);
  }
});

test('Web3 links produce HTTP(S) records that fit the live resolver',()=>{
  const {a}=fixture();
  const convert = value => a.targetUrl(value,'alice.loc');
  const cid='Qm'+'a'.repeat(44);
  assert.equal(convert('ipfs://'+cid+'/docs?a=1#test'),'https://dweb.link/ipfs/'+cid+'/docs?a=1#test');
  assert.equal(convert('ipns://example.org/主页'),'https://dweb.link/ipns/example.org/%E4%B8%BB%E9%A1%B5');
  assert.equal(convert('ar://'+'A'.repeat(43)),'https://arweave.net/'+'A'.repeat(43));
  assert.equal(convert('https://例子.测试/a b'),'https://xn--fsqu00a.xn--0zwm56d/a%20b');
  for (const s of ['javascript:alert(1)','ipfs://bad','ar://abc','ipns://user@example.org',
    'https://admin@example.org','https://example.org/'+'中'.repeat(60),'ipfs://'+cid+'/%2e%2e/else',
    'https://alice.nloc.cc./','http://alice.loc','https://alice.loc.lezi.chat','https://a.com\\path']) {
    assert.throws(()=>convert(s),s);
  }
});

test('silent connection remembers the right wallet across reloads and honors disconnect', async()=>{
  const store=new Map([['nloc-wallet-connected','second']]);
  const first=wallet(other), second=wallet(owner);
  for (let i=0;i<2;i++) {
    const {a}=fixture(store);
    a.addWalletButton(first,'first');
    await a.restoreWallet();
    assert.equal(a.account,null);
    a.addWalletButton(second,'second');
    await a.restoreWallet();
    assert.equal(a.account,owner);
    assert.equal(first.calls.length,0);
    assert.equal(second.calls.includes('eth_requestAccounts'),false);
    assert.equal(second.calls.includes('eth_sendTransaction'),false);
    if (i) a.clearAccount(true);
  }
  const {a}=fixture(store);
  a.addWalletButton(second,'second');
  await a.restoreWallet();
  assert.equal(a.account,null);
});

test('first visit never prompts, returning wallet requests permission at most once',async()=>{
  for (const remembered of [true,false]) {
    const p=wallet(owner,false);
    const {a}=fixture(remembered?new Map([['nloc-wallet-connected','wallet']]):new Map());
    a.addWalletButton(p,'wallet');
    await a.restoreWallet();
    await a.restoreWallet();
    assert.equal(p.calls.filter(m=>m==='eth_requestAccounts').length,remembered?1:0);
    assert.equal(a.account,remembered?owner:null);
  }
});

test('incoming registration, claim and transfer events are checked against live ownership',async()=>{
  const {a}=fixture();
  const p=wallet(owner);
  const receiver='0x'+word(owner);
  const entry=(topics,data)=>({address:a.CONTRACT,topics,data:'0x'+data});
  const registrations=[
    entry([a.registeredTopic,receiver],word(96)+word(500)+word(3000)+abiString('alice')),
    entry([a.claimedTopic,receiver],word(32)+abiString('bob')),
  ];
  const transfer=entry([a.transferTopic,'0x'+word(other),receiver],word(1)+word(64)+abiString('carol'));
  assert.equal(a.eventDomain(transfer,receiver),'carol.nodeloc');
  assert.equal(a.eventDomain({...transfer,removed:true},receiver),null);
  assert.equal(a.eventDomain(transfer,'0x'+word(other)),null);
  assert.equal(a.eventDomain({...transfer,data:'0xbad'},receiver),null);
  a.addWalletButton(p,'test');
  await a.restoreWallet();
  a.setRPC(async(method,params)=>{
    if (method==='eth_blockNumber') return '0x990';
    if (method==='eth_getLogs') return params[0].topics.length===3?[transfer]:registrations;
    if (method==='eth_call') return '0x'+word(params[0].data.includes('626f62')?other:owner);
    throw Error(method);
  });
  await a.loadOwned();
  assert.deepEqual([...a.owned].sort(),['alice.loc','carol.nodeloc']);
  p.events.accountsChanged([]);
  assert.equal(a.owned.size,0);
  assert.equal(a.account,null);
});

test('older purchases are discoverable beyond the first batch of logs',async()=>{
  const {a,element}=fixture();
  a.addWalletButton(wallet(owner),'test');
  await a.restoreWallet();
  let scans=0;
  a.setRPC(async(method,params)=>{
    if (method==='eth_blockNumber') return '0x186a0'; // 100,000
    if (method==='eth_call') return '0x'+word(owner);
    assert.equal(method,'eth_getLogs');
    scans++;
    if(params[0].fromBlock!=='0x0' || params[0].topics.length!==2)return [];
    assert.equal(params[0].toBlock,'0x0');
    return [{address:a.CONTRACT,topics:[a.claimedTopic,'0x'+word(owner)],data:'0x'+word(32)+abiString('early')}];
  });
  await a.loadOwned();
  assert.equal(element('my-earlier').hidden,false);
  assert.equal(scans,20);
  await a.loadOwned(true);
  assert.equal(element('my-earlier').hidden,true);
  assert.equal(scans,22);
  assert.deepEqual([...a.owned],['early.nodeloc']);
});

test('resolver write uses the correct contract, namespace, ABI offsets and zero value',async()=>{
  const {a}=fixture();
  const p=wallet(owner);
  a.addWalletButton(p,'test');
  await a.restoreWallet();
  const record='https://example.org/hello';
  const resolver='0x10f01e288c4bbb4937b048cdc114df23b720aa8b';
  const send=()=>a.sendTx('setRecord(uint8,string,string)',['uint8','string','string'],
    [1,'alice',record],0,'设置跳转',{},resolver);
  let holder=other;
  a.setRPC(async(method,args)=>{
    if (method==='eth_getTransactionReceipt') return {status:'0x1'};
    if (method==='eth_getBalance') return '0x1';
    if (args[0].data.startsWith('0x2b20e397')) return '0x'+word(a.CONTRACT);
    if (args[0].data.startsWith('0x6927a30a')) return '0x'+word(32)+abiString(record);
    return '0x'+word(holder);
  });
  await send();
  assert.equal(p.sent,undefined);
  holder=owner;
  await send();
  assert.equal(p.sent.to,resolver);
  assert.equal(p.sent.value,'0x0');
  assert.equal(p.sent.from,owner);
  assert.equal(p.sent.data,'0xc0208de1'+word(1)+word(96)+word(160)+abiString('alice')+abiString(record));
  assert.equal(a.decodeString('0x'+word(32)+abiString(record)),record);
  assert.throws(()=>a.decodeString('0x'+word(32)+word(9999)));
});
