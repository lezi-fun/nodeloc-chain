import crypto from 'node:crypto';
import { Wallet, Interface } from 'ethers';
import { validLabel } from '../lib/names.js';
import { oauthConfig } from './admin-auth.js';

// .nodeloc 自助认领：NodeLoc OAuth 验证论坛用户名后，后端热签名钱包签发
// EIP-712 voucher，前端自动调用 claimIdentity。热钱包私钥只存服务器环境
// 变量 CLAIM_SIGNER_PRIVATE_KEY，不进仓库；链上 claimSigner 切到热钱包
// 地址后自助认领才启用（status 实时查链判定）。
export const INTENT_COOKIE = 'nloc_claim_intent';
export const VOUCHER_COOKIE = 'nloc_claim_voucher';
const CHAIN_ID = 20261212;
const REGISTRAR = '0xbbb6ced77842c01a820cc04c698723166ca3889c';
const ZERO = '0x' + '0'.repeat(40);
const registrar = new Interface([
  'function claimSigner() view returns(address)',
  'function resolveIdentity(string) view returns(address)',
  'function owner() view returns(address)',
]);

export function hotWallet(env = process.env) {
  const key = env.CLAIM_SIGNER_PRIVATE_KEY || '';
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) return null;
  try {
    return new Wallet(key);
  } catch {
    return null;
  }
}
export const hotAddress = (env = process.env) => hotWallet(env)?.address.toLowerCase() || null;

async function ethCall(data, env, fetchFn) {
  const url = env.CLAIM_RPC_URL || 'https://rpc.nloc.cc';
  const resp = await fetchFn(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'eth_call',
      params: [{ to: REGISTRAR, data }, 'latest'],
    }),
  });
  if (!resp.ok) throw Error('rpc http ' + resp.status);
  const body = await resp.json();
  if (body.error || !body.result) throw Error('rpc error');
  return body.result;
}
const decodeAddr = (method, out) =>
  registrar.decodeFunctionResult(method, out)[0].toLowerCase();

export async function claimStatus(env = process.env, fetchFn = fetch) {
  const hot = hotAddress(env);
  if (!hot) return { configured: false, enabled: false, signer: null, current: null };
  try {
    const current = decodeAddr(
      'claimSigner',
      await ethCall(registrar.encodeFunctionData('claimSigner'), env, fetchFn),
    );
    return { configured: true, enabled: current === hot, signer: hot, current };
  } catch {
    return { configured: true, enabled: false, signer: hot, current: null };
  }
}

// 用户名 -> label：严格小写化后校验，非法字符/保留名/长度不符一律拒绝，
// 不做任何替换映射，避免与论坛用户名不一致的认领。
export function labelForUsername(username) {
  const label = String(username || '').trim().toLowerCase();
  return validLabel(label) ? label : null;
}

const hits = new Map();
export function rateLimited(key, now = Date.now(), limit = 5, windowMs = 3600e3) {
  const list = (hits.get(key) || []).filter((t) => now - t < windowMs);
  if (list.length >= limit) return true;
  list.push(now);
  hits.set(key, list);
  return false;
}

export async function issueVoucher({ username, claimant }, env = process.env, fetchFn = fetch, now = Date.now()) {
  const label = labelForUsername(username);
  if (!label) return { error: 'invalid_username' };
  if (!/^0x[0-9a-fA-F]{40}$/.test(claimant || '') || claimant.toLowerCase() === ZERO)
    return { error: 'invalid_claimant' };
  const wallet = hotWallet(env);
  if (!wallet) return { error: 'not_configured' };
  const status = await claimStatus(env, fetchFn);
  if (!status.enabled) return { error: 'not_enabled' };
  const holder = decodeAddr(
    'resolveIdentity',
    await ethCall(registrar.encodeFunctionData('resolveIdentity', [label]), env, fetchFn),
  );
  if (holder !== ZERO) return { error: 'already_claimed', holder };
  const deadline = Math.floor(now / 1000) + 3600;
  const signature = await wallet.signTypedData(
    { name: 'NodeLocRegistrar', version: '1', chainId: CHAIN_ID, verifyingContract: REGISTRAR },
    {
      Claim: [
        { name: 'label', type: 'string' },
        { name: 'claimant', type: 'address' },
        { name: 'deadline', type: 'uint256' },
      ],
    },
    { label, claimant: claimant.toLowerCase(), deadline },
  );
  console.log(
    JSON.stringify({
      audit: 'claim_voucher_issued',
      label,
      claimant: claimant.toLowerCase(),
      deadline,
      at: new Date(now).toISOString(),
    }),
  );
  return { label, claimant: claimant.toLowerCase(), deadline, signature };
}

// 意图/voucher cookie：HMAC 签名（密钥由 OAuth client secret 派生），
// 两台源站同配置可互认。
function cookieKey(env) {
  const { clientSecret } = oauthConfig(env);
  if (!clientSecret) return null;
  return crypto.createHmac('sha256', clientSecret).update('nloc-claim-cookie-v1').digest();
}
export function sealCookie(data, env = process.env, ttlMs = 600e3, now = Date.now()) {
  const key = cookieKey(env);
  if (!key) return null;
  const payload = Buffer.from(JSON.stringify({ ...data, exp: now + ttlMs })).toString('base64url');
  const sig = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  return payload + '.' + sig;
}
export function openCookie(value, env = process.env, now = Date.now()) {
  const key = cookieKey(env);
  if (!key || !value) return null;
  const [payload, sig] = String(value).split('.');
  if (!payload || !sig) return null;
  const expect = crypto.createHmac('sha256', key).update(payload).digest('base64url');
  const a = Buffer.from(sig),
    b = Buffer.from(expect);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString());
    return data.exp >= now ? data : null;
  } catch {
    return null;
  }
}
