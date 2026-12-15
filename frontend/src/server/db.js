import { DatabaseSync } from 'node:sqlite';
import { resolve, dirname } from 'node:path';
import { mkdirSync } from 'node:fs';
import { jsonRpc } from '../lib/network.js';

export const nodeRpc = (method, params = []) =>
  jsonRpc(process.env.RPC_URL || 'http://127.0.0.1:8545', method, params);
export function database(path = process.env.DB_PATH || resolve('data/explorer.db')) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec('PRAGMA busy_timeout=5000;');
  db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS blocks(
  number INTEGER PRIMARY KEY, hash TEXT, parent_hash TEXT, miner TEXT,
  timestamp INTEGER, gas_used INTEGER, gas_limit INTEGER,
  difficulty TEXT, size INTEGER, tx_count INTEGER, base_fee TEXT);
CREATE TABLE IF NOT EXISTS txs(
  hash TEXT PRIMARY KEY, block_number INTEGER, tx_index INTEGER,
  from_addr TEXT, to_addr TEXT, value TEXT, gas INTEGER,
  gas_price TEXT, effective_gas_price TEXT, gas_used INTEGER,
  status INTEGER, contract_address TEXT, input TEXT, nonce INTEGER, type INTEGER);
CREATE INDEX IF NOT EXISTS idx_txs_block ON txs(block_number);
CREATE INDEX IF NOT EXISTS idx_txs_from ON txs(from_addr);
CREATE INDEX IF NOT EXISTS idx_txs_to ON txs(to_addr);
CREATE INDEX IF NOT EXISTS idx_txs_contract ON txs(contract_address);
CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT);`);
  return db;
}

export function getDb() {
  return (globalThis.nodeLocExplorerDB ??= database());
}

export function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
export function status(db = getDb()) {
  return {
    ...db
      .prepare('SELECT MAX(number) indexed_height,(SELECT COUNT(*) FROM txs) total_txs FROM blocks')
      .get(),
  };
}
