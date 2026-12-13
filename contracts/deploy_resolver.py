#!/usr/bin/env python3
"""把 NodeLocResolver 部署到 NodeLoc 链（chainId 20261212）。

默认 dry-run：只查链状态、估算费用、检查部署者余额，不发交易。
加 --execute 才真正签名部署。constructor 只需注册合约地址，
部署后校验 registrar() 读数；若设置了 OWNER_ADDRESS，
把部署者剩余余额（扣转账 gas 后）扫回该地址。

环境变量：
  DEPLOYER_ADDRESS   部署者地址（需有少量 NLOC 作 gas）
  DEPLOYER_WALLET_DIR   部署者钱包目录（含 data/keystore/ 与 password.txt）
  REGISTRAR_ADDRESS  注册合约地址（默认现行合约）
  OWNER_ADDRESS      可选，部署后剩余余额扫回地址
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
from eth_utils import keccak

BASE = os.path.dirname(os.path.abspath(__file__))
# 部署钱包 keystore 目录与密码文件通过环境变量传入，不要写死在代码里
WALLET_DIR = os.environ.get("DEPLOYER_WALLET_DIR", "")
RPC = os.environ.get("NODELOC_RPC", "https://nl-rpc.lezi.chat")
CHAIN_ID = 20261212
DEPLOYER = os.environ.get("DEPLOYER_ADDRESS", "")
REGISTRAR = os.environ.get(
    "REGISTRAR_ADDRESS", "0xbbb6ced77842c01a820cc04c698723166ca3889c")
OWNER = os.environ.get("OWNER_ADDRESS", "")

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
    path = os.path.join(BASE, "build", "NodeLocResolver.bin")
    if not os.path.exists(path):
        print("找不到 build/NodeLocResolver.bin，请先按 README 用 "
              "--evm-version paris 编译。", file=sys.stderr)
        sys.exit(2)
    bytecode = open(path).read().strip()
    return "0x" + bytecode + abi_encode(["address"], [REGISTRAR]).hex()

def wait_receipt(tx_hash):
    for _ in range(600):
        receipt = rpc("eth_getTransactionReceipt", [tx_hash])
        if receipt:
            return receipt
        time.sleep(2)
    return None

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
    code = rpc("eth_getCode", [REGISTRAR, "latest"])
    assert code not in ("0x", "0x0"), f"registrar 地址 {REGISTRAR} 上没有合约代码"
    data = deploy_data()
    gas_est = int(rpc("eth_estimateGas", [{"from": DEPLOYER, "data": data}]), 16)
    gas_limit = int(gas_est * 1.2)
    cost_wei = gas_limit * gas_price
    print(f"链高度 {height}，chainId {chain_id}")
    print(f"部署者 {DEPLOYER}")
    print(f"registrar={REGISTRAR}")
    if OWNER:
        print(f"部署后剩余余额扫回 {OWNER}")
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
    receipt = wait_receipt(tx_hash)
    if receipt is None:
        print("超时未确认，请手动查 tx 状态，不要重复部署。")
        return 3
    print(f"status={int(receipt['status'],16)} block={int(receipt['blockNumber'],16)} "
          f"gasUsed={int(receipt['gasUsed'],16)}")
    print(f"合约地址: {receipt['contractAddress']}")
    if int(receipt["status"], 16) != 1:
        return 1
    contract = receipt["contractAddress"]

    # 校验 registrar() 读数与预期一致（eth_call 偶发读到旧状态，重试）
    call = "0x" + keccak(b"registrar()")[:4].hex()
    registrar_val = ""
    for _ in range(5):
        out = rpc("eth_call", [{"to": contract, "data": call}, "latest"])
        registrar_val = "0x" + out[-40:]
        if registrar_val.lower() == REGISTRAR.lower():
            break
        time.sleep(3)
    print(f"registrar()={registrar_val}")
    assert registrar_val.lower() == REGISTRAR.lower(), "registrar() 读数与预期不符"

    json.dump({"contract": contract, "registrar": REGISTRAR, "tx": tx_hash,
               "block": int(receipt["blockNumber"], 16),
               "gas_used": int(receipt["gasUsed"], 16)},
              open(os.path.join(BASE, "deployment-resolver.json"), "w"), indent=2)

    # 剩余余额扫回 OWNER_ADDRESS（若设置且不是部署者自己）
    if OWNER and OWNER.lower() != DEPLOYER.lower():
        sweep_gas_price = int(rpc("eth_gasPrice", []), 16)
        remaining = int(rpc("eth_getBalance", [DEPLOYER, "latest"]), 16)
        amount = remaining - 21000 * sweep_gas_price
        if amount <= 0:
            print(f"部署者剩余 {remaining / 1e18:.8f} NLOC 不够付扫回转账 gas，跳过扫回。")
        else:
            nonce = int(rpc("eth_getTransactionCount", [DEPLOYER, "pending"]), 16)
            tx = {"nonce": nonce, "gasPrice": sweep_gas_price, "gas": 21000,
                  "to": OWNER, "value": amount, "data": "0x", "chainId": CHAIN_ID}
            signed = account.sign_transaction(tx)
            sweep_hash = rpc("eth_sendRawTransaction",
                             ["0x" + signed.raw_transaction.hex()])
            print(f"扫回交易已广播: {sweep_hash}（{amount / 1e18:.8f} NLOC → {OWNER}）")
            sweep_receipt = wait_receipt(sweep_hash)
            if sweep_receipt is None:
                print("扫回超时未确认，请手动查 tx 状态。")
                return 3
            print(f"扫回 status={int(sweep_receipt['status'],16)} "
                  f"block={int(sweep_receipt['blockNumber'],16)}")
            if int(sweep_receipt["status"], 16) != 1:
                return 1
    return 0

if __name__ == "__main__":
    sys.exit(main())
