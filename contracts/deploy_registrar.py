#!/usr/bin/env python3
"""把 NodeLocRegistrar 部署到 NodeLoc 链（chainId 20261212）。

默认 dry-run：只查链状态、估算费用、检查部署者余额，不发交易。
加 --execute 才真正签名部署。constructor 三参数
(owner/treasury/claimSigner) 由环境变量指定，部署者只出 gas。

环境变量：
  DEPLOYER_ADDRESS   部署者地址（需有少量 NLOC 作 gas）
  OWNER_ADDRESS      合约 owner（默认同部署者）
  TREASURY_ADDRESS   注册费收取地址（默认同 owner）
  CLAIM_SIGNER_ADDRESS  认领凭证签发地址（默认同 owner）
  DEPLOYER_WALLET_DIR   部署者钱包目录（含 data/keystore/ 与 password.txt）
  NODELOC_RPC        RPC 地址（默认 https://nl-rpc.lezi.chat）

私钥只在进程内解密，不打印、不落盘。
"""
import argparse
import json
import os
import sys
import time
import urllib.request

from eth_account import Account
from eth_abi import encode as abi_encode

BASE = os.path.dirname(os.path.abspath(__file__))
# 部署钱包 keystore 目录与密码文件通过环境变量传入，不要写死在代码里
WALLET_DIR = os.environ.get("DEPLOYER_WALLET_DIR", "")
RPC = os.environ.get("NODELOC_RPC", "https://nl-rpc.lezi.chat")
CHAIN_ID = 20261212
DEPLOYER = os.environ.get("DEPLOYER_ADDRESS", "")
OWNER = os.environ.get("OWNER_ADDRESS", DEPLOYER)
TREASURY = os.environ.get("TREASURY_ADDRESS", OWNER)
CLAIM_SIGNER = os.environ.get("CLAIM_SIGNER_ADDRESS", OWNER)

_rpc_id = 0
def rpc(method, params):
    global _rpc_id
    _rpc_id += 1
    req = urllib.request.Request(
        RPC,
        data=json.dumps({"jsonrpc": "2.0", "id": _rpc_id, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json", "User-Agent": "nodeloc-deploy/1.0"},
    )
    for attempt in range(4):  # 网络偶发断连时重试
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                out = json.load(resp)
            break
        except Exception:
            if attempt == 3:
                raise
            time.sleep(3)
    if "error" in out:
        raise RuntimeError(f"{method}: {out['error']}")
    return out["result"]

def deploy_data():
    bytecode = open(os.path.join(BASE, "build", "NodeLocRegistrar.bin")).read().strip()
    return "0x" + bytecode + abi_encode(
        ["address", "address", "address"], [OWNER, TREASURY, CLAIM_SIGNER]).hex()

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--execute", action="store_true", help="真正发送部署交易（默认只 dry-run）")
    args = parser.parse_args()
    if not DEPLOYER:
        print("请先设置环境变量 DEPLOYER_ADDRESS", file=sys.stderr)
        return 2

    chain_id = int(rpc("eth_chainId", []), 16)
    assert chain_id == CHAIN_ID, f"chainId 不符: {chain_id}"
    height = int(rpc("eth_blockNumber", []), 16)
    gas_price = int(rpc("eth_gasPrice", []), 16)
    balance = int(rpc("eth_getBalance", [DEPLOYER, "latest"]), 16)
    data = deploy_data()
    gas_est = int(rpc("eth_estimateGas", [{"from": DEPLOYER, "data": data}]), 16)
    gas_limit = int(gas_est * 1.2)
    cost_wei = gas_limit * gas_price
    print(f"链高度 {height}，chainId {chain_id}")
    print(f"部署者 {DEPLOYER}")
    print(f"owner={OWNER} treasury={TREASURY} claimSigner={CLAIM_SIGNER}")
    print(f"gasPrice {gas_price / 1e9:.3f} gwei，估算 gas {gas_est}，gasLimit 取 {gas_limit}")
    print(f"预计费用上限 {cost_wei / 1e18:.8f} NLOC")
    print(f"部署者余额 {balance / 1e18:.8f} NLOC")
    if balance < cost_wei:
        print(f"余额不足：还差 {(cost_wei - balance) / 1e18:.8f} NLOC，"
              f"请先给部署者转入少量 NLOC 再加 --execute 运行。")
        return 2
    if not args.execute:
        print("dry-run 结束，未发交易。确认无误后加 --execute 部署。")
        return 0

    keystore_dir = os.path.join(WALLET_DIR, "data", "keystore")
    keystore_file = os.path.join(keystore_dir, os.listdir(keystore_dir)[0])
    password = open(os.path.join(WALLET_DIR, "password.txt")).read().strip()
    key = Account.decrypt(json.load(open(keystore_file)), password)
    account = Account.from_key(key)
    assert account.address.lower() == DEPLOYER.lower(), "钱包地址与 DEPLOYER_ADDRESS 不符"

    nonce = int(rpc("eth_getTransactionCount", [DEPLOYER, "pending"]), 16)
    tx = {"nonce": nonce, "gasPrice": gas_price, "gas": gas_limit,
          "to": None, "value": 0, "data": data, "chainId": CHAIN_ID}
    signed = account.sign_transaction(tx)
    tx_hash = rpc("eth_sendRawTransaction", ["0x" + signed.raw_transaction.hex()])
    print(f"部署交易已广播: {tx_hash}")
    for _ in range(600):
        receipt = rpc("eth_getTransactionReceipt", [tx_hash])
        if receipt:
            break
        time.sleep(2)
    else:
        print("超时未确认，请手动查 tx 状态，不要重复部署。")
        return 3
    print(f"status={int(receipt['status'],16)} block={int(receipt['blockNumber'],16)} "
          f"gasUsed={int(receipt['gasUsed'],16)}")
    print(f"合约地址: {receipt['contractAddress']}")
    json.dump({"contract": receipt["contractAddress"], "tx": tx_hash,
               "block": int(receipt["blockNumber"], 16),
               "gas_used": int(receipt["gasUsed"], 16)},
              open(os.path.join(BASE, "deployment.json"), "w"), indent=2)
    return 0 if int(receipt["status"], 16) == 1 else 1

if __name__ == "__main__":
    sys.exit(main())
