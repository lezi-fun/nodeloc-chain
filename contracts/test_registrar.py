#!/usr/bin/env python3
"""NodeLocRegistrar 本地测试链测试。

起一条独立 core-geth 测试链（新 datadir、测试 chainId、确定性测试账户预分配），
部署合约（部署者与 owner 分离，验证 constructor 三参数），逐项验证域名规则。
测试账户私钥由固定字符串派生，仅供本地测试，绝不要往这些地址在正式链上打钱。
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

from eth_account import Account
from eth_account.messages import encode_defunct
from eth_abi import encode as abi_encode
from eth_utils import keccak, to_checksum_address

BASE = os.path.dirname(os.path.abspath(__file__))
GETH = os.environ.get("GETH_BIN", "geth")  # core-geth 二进制路径
DAGDIR = os.path.join(BASE, "testchain", "dag")
DATADIR = os.path.join(BASE, "testchain", "data")
RPC = "http://127.0.0.1:18545"
CHAIN_ID = 20261299
ETHER = 10**18
GAS_PRICE = 2 * 10**9

def test_account(name):
    return Account.from_key(keccak(f"nodeloc-local-test-{name}".encode()))

DEPLOYER = test_account("deployer")      # 部署者：只部署，不是 owner
USER = test_account("user")              # owner + treasury + claimSigner
ALICE = test_account("alice")
BOB = test_account("bob")
MALLORY = test_account("mallory")

results = []
def record(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}", flush=True)

_rpc_id = 0
def rpc(method, params):
    global _rpc_id
    _rpc_id += 1
    req = urllib.request.Request(
        RPC,
        data=json.dumps({"jsonrpc": "2.0", "id": _rpc_id, "method": method, "params": params}).encode(),
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        out = json.load(resp)
    if "error" in out:
        raise RuntimeError(f"{method}: {out['error']}")
    return out["result"]

def call_data(sig, types, values):
    return "0x" + (keccak(sig.encode())[:4] + abi_encode(types, values)).hex()

def eth_call(to, data, sender=None, value=0):
    tx = {"to": to, "data": data, "value": hex(value)}
    if sender:
        tx["from"] = sender
    return rpc("eth_call", [tx, "latest"])

def call_addr(contract, sig, types, values):
    out = eth_call(contract, call_data(sig, types, values))
    return "0x" + out[-40:]

def call_uint(contract, sig, types, values):
    return int(eth_call(contract, call_data(sig, types, values)), 16)

def balance(addr):
    return int(rpc("eth_getBalance", [addr, "latest"]), 16)

def send(account, to, data, value=0, gas=500_000):
    nonce = int(rpc("eth_getTransactionCount", [account.address, "pending"]), 16)
    tx = {
        "nonce": nonce, "gasPrice": GAS_PRICE, "gas": gas,
        "to": to_checksum_address(to) if to else None,
        "value": value, "data": data, "chainId": CHAIN_ID,
    }
    signed = account.sign_transaction(tx)
    tx_hash = rpc("eth_sendRawTransaction", ["0x" + signed.raw_transaction.hex()])
    for _ in range(240):
        receipt = rpc("eth_getTransactionReceipt", [tx_hash])
        if receipt:
            return tx_hash, receipt
        time.sleep(0.5)
    raise TimeoutError(f"tx {tx_hash} no receipt")

def expect_ok(name, account, to, data, value=0, gas=500_000):
    tx_hash, receipt = send(account, to, data, value, gas)
    ok = int(receipt["status"], 16) == 1
    record(name, ok, f"gasUsed={int(receipt['gasUsed'],16)}")
    return receipt

def expect_revert(name, account, contract, data, value=0, send_onchain=False):
    """eth_call 应 revert；可选再发上链确认 status=0。
    eth_call 偶发读到上一区块状态（刚确认的交易未反映），重试几次。"""
    reason = None
    for attempt in range(4):
        try:
            eth_call(contract, data, sender=account.address, value=value)
            time.sleep(3)
        except RuntimeError as e:
            reason = str(e)
            break
    if reason is None:
        record(name, False, "eth_call 未 revert（重试4次）")
        return
    if send_onchain:
        _, receipt = send(account, contract, data, value)
        ok = int(receipt["status"], 16) == 0
        record(name, ok, f"上链 status=0; {reason[:120]}")
    else:
        record(name, True, reason[:120])

def voucher(contract, label, claimant_addr, deadline, signer):
    # EIP-712，与 names.html 页面 eth_signTypedData_v4 的 typed data 结构完全一致
    domain = {"name": "NodeLocRegistrar", "version": "1",
              "chainId": CHAIN_ID, "verifyingContract": contract}
    types = {"Claim": [
        {"name": "label", "type": "string"},
        {"name": "claimant", "type": "address"},
        {"name": "deadline", "type": "uint256"},
    ]}
    message = {"label": label, "claimant": claimant_addr, "deadline": deadline}
    signed = Account.sign_typed_data(signer.key, domain, types, message)
    return signed.signature.hex()

def main():
    os.makedirs(os.path.dirname(DATADIR), exist_ok=True)
    genesis = {
        "config": json.load(open(os.path.expanduser(
            os.path.join(BASE, "..", "genesis.json"))))["config"],
        "nonce": "0x0",
        "timestamp": hex(int(time.time())),
        "extraData": "0x4e6f64654c6f6354657374",
        "gasLimit": "0x1c9c380",
        "difficulty": "0x20000",
        "mixHash": "0x" + "00" * 32,
        "coinbase": "0x" + "00" * 20,
        "alloc": {
            a.address[2:].lower(): {"balance": hex(b * ETHER)}
            for a, b in [(DEPLOYER, 100), (USER, 100), (ALICE, 5000),
                         (BOB, 5000), (MALLORY, 5000)]
        },
        "number": "0x0", "gasUsed": "0x0",
        "parentHash": "0x" + "00" * 32,
    }
    genesis["config"]["chainId"] = CHAIN_ID
    genesis_path = os.path.join(BASE, "testchain", "genesis.json")
    json.dump(genesis, open(genesis_path, "w"), indent=2)

    subprocess.run(["rm", "-rf", DATADIR], check=True)
    subprocess.run([GETH, "--datadir", DATADIR, "init", genesis_path],
                   check=True, capture_output=True, text=True)
    log = open(os.path.join(BASE, "testchain", "geth.log"), "w")
    proc = subprocess.Popen([
        GETH, "--datadir", DATADIR, "--networkid", str(CHAIN_ID),
        "--http", "--http.addr", "127.0.0.1", "--http.port", "18545",
        "--http.api", "eth,net,web3",
        "--mine", "--miner.threads", "1", "--miner.etherbase", DEPLOYER.address,
        "--ethash.dagdir", DAGDIR, "--nodiscover", "--maxpeers", "0",
        "--ipcdisable", "--verbosity", "3",
    ], stdout=log, stderr=subprocess.STDOUT)
    try:
        for i in range(700):  # 首次要生成 epoch 0 DAG，约 5 分钟
            try:
                if int(rpc("eth_blockNumber", []), 16) >= 1:
                    break
            except Exception:
                pass
            if i % 30 == 29:
                print(f"等待出块… {i+1}s", flush=True)
            time.sleep(1)
        else:
            raise RuntimeError("本地测试链未出块")
        print(f"测试链 chainId={int(rpc('eth_chainId', []),16)} "
              f"height={int(rpc('eth_blockNumber', []),16)}", flush=True)

        bytecode = open(os.path.join(BASE, "build", "NodeLocRegistrar.bin")).read().strip()
        deploy_data = "0x" + bytecode + abi_encode(
            ["address", "address", "address"],
            [USER.address, USER.address, USER.address]).hex()
        receipt = expect_ok("部署合约（部署者≠owner）", DEPLOYER, None, deploy_data, gas=2_000_000)
        contract = receipt["contractAddress"]
        deploy_gas = int(receipt["gasUsed"], 16)
        print(f"合约地址 {contract} 部署 gasUsed={deploy_gas}", flush=True)

        owner_val = ""
        for _ in range(4):  # eth_call 偶发读到旧状态，重试
            owner_val = call_addr(contract, "owner()", [], [])
            if owner_val.lower() == USER.address.lower():
                break
            time.sleep(3)
        record("owner=用户地址", owner_val.lower() == USER.address.lower(),
               f"owner()={owner_val}")
        record("treasury=用户地址", call_addr(contract, "treasury()", [], []).lower() == USER.address.lower())
        record("claimSigner=用户地址", call_addr(contract, "claimSigner()", [], []).lower() == USER.address.lower())
        record("部署者不是 owner", DEPLOYER.address.lower() != USER.address.lower())

        now = int(time.time())
        deadline = now + 3600
        claim = lambda label, dl, sig: call_data(
            "claimIdentity(string,uint256,bytes)", ["string", "uint256", "bytes"],
            [label, dl, bytes.fromhex(sig.removeprefix("0x"))])

        # --- .nodeloc 身份名 ---
        sig = voucher(contract, "alice-id", ALICE.address, deadline, USER)
        expect_ok(".nodeloc 正确凭证认领 alice-id（alice）", ALICE, contract,
                  claim("alice-id", deadline, sig))
        record("resolveIdentity(alice-id)=alice",
               call_addr(contract, "resolveIdentity(string)", ["string"], ["alice-id"]).lower()
               == ALICE.address.lower())

        bad_sig = voucher(contract, "bob", BOB.address, deadline, MALLORY)
        expect_revert(".nodeloc 错误签发人凭证被拒", BOB, contract,
                      claim("bob", deadline, bad_sig), send_onchain=True)

        expired_sig = voucher(contract, "bob", BOB.address, 1, USER)
        expect_revert(".nodeloc 过期凭证被拒", BOB, contract, claim("bob", 1, expired_sig))

        alice_sig = voucher(contract, "alice", ALICE.address, deadline, USER)
        expect_revert(".nodeloc 冒领他人名字被拒（凭证绑 alice，mallory 提交）",
                      MALLORY, contract, claim("alice", deadline, alice_sig))
        expect_ok(".nodeloc 本人认领 alice", ALICE, contract, claim("alice", deadline, alice_sig))

        expect_revert(".nodeloc 重复认领被拒", ALICE, contract,
                      claim("alice-id", deadline, sig))

        admin_sig = voucher(contract, "admin", ALICE.address, deadline, USER)
        expect_revert(".nodeloc 保留名 admin 被拒", ALICE, contract,
                      claim("admin", deadline, admin_sig))

        expect_ok(".nodeloc 认领后转让 alice-id alice→bob", ALICE, contract,
                  call_data("transferIdentity(string,address)", ["string", "address"],
                            ["alice-id", BOB.address]))
        record("转让后 resolveIdentity(alice-id)=bob",
               call_addr(contract, "resolveIdentity(string)", ["string"], ["alice-id"]).lower()
               == BOB.address.lower())
        expect_revert(".nodeloc 非持有者转让被拒", ALICE, contract,
                      call_data("transferIdentity(string,address)", ["string", "address"],
                                ["alice-id", MALLORY.address]))

        # --- .loc 抢注名 ---
        record("priceOf 3字符=1000", call_uint(contract, "priceOf(string)", ["string"], ["abc"]) == 1000 * ETHER)
        record("priceOf 4字符=500", call_uint(contract, "priceOf(string)", ["string"], ["abcd"]) == 500 * ETHER)
        record("priceOf 5+字符=100", call_uint(contract, "priceOf(string)", ["string"], ["alice"]) == 100 * ETHER)

        treasury_before = balance(USER.address)
        reg = lambda label: call_data("registerLoc(string)", ["string"], [label])
        expect_ok(".loc 注册 abc（3字符，付1000）", ALICE, contract, reg("abc"), 1000 * ETHER)
        record("注册费 1000 进金库", balance(USER.address) - treasury_before == 1000 * ETHER)
        record("resolveLoc(abc)=alice",
               call_addr(contract, "resolveLoc(string)", ["string"], ["abc"]).lower()
               == ALICE.address.lower())
        expiry1 = call_uint(contract, "locExpiry(string)", ["string"], ["abc"])
        record(".loc 有效期约365天", abs(expiry1 - (int(time.time()) + 365 * 86400)) < 600,
               f"expiry={expiry1}")

        treasury_before = balance(USER.address)
        expect_ok(".loc 注册 abcd（4字符，付500）", BOB, contract, reg("abcd"), 500 * ETHER)
        record("注册费 500 进金库", balance(USER.address) - treasury_before == 500 * ETHER)

        treasury_before = balance(USER.address)
        expect_ok(".loc 注册 alice（5字符，付100，bob 持有）", BOB, contract, reg("alice"), 100 * ETHER)
        record("注册费 100 进金库", balance(USER.address) - treasury_before == 100 * ETHER)
        record("命名空间独立：alice.nodeloc=alice 且 alice.loc=bob",
               call_addr(contract, "resolveIdentity(string)", ["string"], ["alice"]).lower() == ALICE.address.lower()
               and call_addr(contract, "resolveLoc(string)", ["string"], ["alice"]).lower() == BOB.address.lower())

        expect_revert(".loc 重复注册被拒", MALLORY, contract, reg("abc"),
                      1000 * ETHER, send_onchain=True)
        expect_revert(".loc 保留名 admin 被拒", MALLORY, contract, reg("admin"), 100 * ETHER)
        expect_revert(".loc 少付被拒（xyz 付999）", MALLORY, contract, reg("xyz"), 999 * ETHER)
        expect_revert(".loc 大写 label 被拒", MALLORY, contract, reg("Alice"), 100 * ETHER)
        expect_revert(".loc 过短 label 被拒", MALLORY, contract, reg("ab"), 1000 * ETHER)

        treasury_before = balance(USER.address)
        expect_ok(".loc 多付退回（hello 付150，价100）", MALLORY, contract, reg("hello"), 150 * ETHER)
        record("多付时金库只收100", balance(USER.address) - treasury_before == 100 * ETHER)

        expect_ok(".loc 转让 abc alice→bob", ALICE, contract,
                  call_data("transferLoc(string,address)", ["string", "address"],
                            ["abc", BOB.address]))
        record("转让后 resolveLoc(abc)=bob",
               call_addr(contract, "resolveLoc(string)", ["string"], ["abc"]).lower()
               == BOB.address.lower())
        expect_revert(".loc 非持有者续费被拒", ALICE, contract,
                      call_data("renewLoc(string)", ["string"], ["abc"]), 1000 * ETHER)

        treasury_before = balance(USER.address)
        expect_ok(".loc 续费 abc（付1000）", BOB, contract,
                  call_data("renewLoc(string)", ["string"], ["abc"]), 1000 * ETHER)
        expiry2 = call_uint(contract, "locExpiry(string)", ["string"], ["abc"])
        record("续费后到期时间 +365天", expiry2 - expiry1 == 365 * 86400,
               f"{expiry1} -> {expiry2}")
        record("续费 1000 进金库", balance(USER.address) - treasury_before == 1000 * ETHER)

        # --- 管理权限 ---
        expect_revert("非 owner setReserved 被拒", DEPLOYER, contract,
                      call_data("setReserved(string,bool)", ["string", "bool"], ["testname", True]))
        expect_ok("owner setReserved testname", USER, contract,
                  call_data("setReserved(string,bool)", ["string", "bool"], ["testname", True]))
        expect_revert("新保留名注册被拒", MALLORY, contract, reg("testname"), 100 * ETHER)

        passed = sum(1 for _, ok, _ in results if ok)
        print(f"\n=== {passed}/{len(results)} 通过；部署 gasUsed={deploy_gas} ===")
        json.dump({"contract": contract, "deploy_gas": deploy_gas,
                   "results": [{"name": n, "ok": ok, "detail": d} for n, ok, d in results]},
                  open(os.path.join(BASE, "testchain", "test-results.json"), "w"),
                  ensure_ascii=False, indent=2)
        return 0 if passed == len(results) else 1
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=15)
        except subprocess.TimeoutExpired:
            proc.kill()
        log.close()

if __name__ == "__main__":
    sys.exit(main())
