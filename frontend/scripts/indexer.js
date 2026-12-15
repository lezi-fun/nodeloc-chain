import { pathToFileURL } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { database, transaction, nodeRpc } from '../src/server/db.js';
import { CHAIN_ID, HASH } from '../src/lib/network.js';

const num = (value) => Number(value ?? 0);
const wei = (value) => BigInt(value ?? 0).toString();
function checkpoint(db, n) {
  db.prepare("INSERT OR REPLACE INTO meta VALUES('last_indexed',?)").run(String(n));
}
export function height(db) {
  return Number(db.prepare("SELECT value FROM meta WHERE key='last_indexed'").get()?.value ?? -1);
}
function save(db, b, receipts, reorg) {
  const n = num(b.number);
  transaction(db, () => {
    // Replace the old fork only when the first new block and its receipts can be committed.
    if (reorg) {
      db.prepare('DELETE FROM txs WHERE block_number>=?').run(n);
      db.prepare('DELETE FROM blocks WHERE number>=?').run(n);
    }
    db.prepare('INSERT OR REPLACE INTO blocks VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(
      n,
      b.hash,
      b.parentHash,
      (b.miner || '').toLowerCase(),
      num(b.timestamp),
      num(b.gasUsed),
      num(b.gasLimit),
      wei(b.difficulty),
      num(b.size),
      b.transactions.length,
      wei(b.baseFeePerGas),
    );
    db.prepare('DELETE FROM txs WHERE block_number=?').run(n);
    const insert = db.prepare('INSERT OR REPLACE INTO txs VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    b.transactions.forEach((t, i) => {
      const r = receipts[i];
      if (!r || r.blockHash !== b.hash || r.transactionHash !== t.hash)
        throw Error('Receipt unavailable or chain changed');
      insert.run(
        t.hash,
        n,
        num(t.transactionIndex),
        t.from.toLowerCase(),
        t.to?.toLowerCase() || null,
        wei(t.value),
        num(t.gas),
        wei(t.gasPrice),
        wei(r.effectiveGasPrice ?? t.gasPrice),
        num(r.gasUsed),
        r.status == null ? null : num(r.status),
        r.contractAddress?.toLowerCase() || null,
        t.input || '0x',
        num(t.nonce),
        num(t.type),
      );
    });
    checkpoint(db, n);
  });
}

// Single writer. Recheck the indexed head even when there is no new height.
export async function sync(db, rpc = nodeRpc) {
  if (Number(await rpc('eth_chainId')) !== CHAIN_ID) throw Error('Wrong chain ID');
  const tipHex = await rpc('eth_blockNumber');
  if (!/^0x[\da-f]+$/i.test(tipHex) || !Number.isSafeInteger(Number(tipHex)))
    throw Error('Invalid chain height');
  const tip = Number(tipHex);
  const block = (n, full) => rpc('eth_getBlockByNumber', ['0x' + n.toString(16), full]);
  const last = height(db);
  if (tip < last) throw Error('RPC behind index. Waiting for the node to catch up.');
  let n = last;
  let previous;
  const read = db.prepare('SELECT hash FROM blocks WHERE number=?');
  while (n >= 0) {
    const b = await block(n, false);
    if (!b || !HASH.test(b.hash) || num(b.number) !== n) throw Error('Missing node header');
    if (read.get(n)?.hash === b.hash) {
      previous = b.hash;
      break;
    }
    if (n === 0) throw Error('Genesis mismatch. Check DB_PATH and RPC_URL.');
    n--;
  }
  const forkPoint = n;
  for (n++; n <= tip; n++) {
    const b = await block(n, true);
    if (!b || !HASH.test(b.hash) || num(b.number) !== n || (n > 0 && b.parentHash !== previous))
      throw Error('Chain changed; retry');
    const receipts = [];
    for (let i = 0; i < b.transactions.length; i += 12) {
      const batch = b.transactions.slice(i, i + 12);
      receipts.push(
        ...(await Promise.all(batch.map((t) => rpc('eth_getTransactionReceipt', [t.hash])))),
      );
    }
    save(db, b, receipts, last > forkPoint && n === forkPoint + 1);
    previous = b.hash;
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const db = database();
  for (;;) {
    try {
      await sync(db);
      await sleep(3000);
    } catch (err) {
      console.error('Indexer:', err.message);
      await sleep(5000);
    }
  }
}
