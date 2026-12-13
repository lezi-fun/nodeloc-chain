#!/usr/bin/env python3
"""NodeLocResolver 本地测试链测试。

起一条独立 core-geth 测试链（testchain-resolver/ 目录、测试 chainId、
确定性测试账户预分配），部署 NodeLocRegistrar + NodeLocResolver，
逐项验证 URL 记录规则：仅 holder 可设、URL 校验、清除、转让后旧记录
失效、两个命名空间独立、非法 namespace 被拒。
测试账户私钥由固定字符串派生，仅供本地测试，绝不要往这些地址在正式链上打钱。

环境变量：
  GETH_BIN   core-geth 二进制路径（默认 geth）
  DAG_DIR    Ethash DAG 目录（默认 testchain-resolver/dag，可指向已有 DAG 复用）
编译产物需先生成在 build/（见 README 的 paris 编译命令，两个合约一起编）。
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

from eth_account import Account
from eth_abi import decode as abi_decode
from eth_abi import encode as abi_encode
from eth_utils import keccak, to_checksum_address

BASE = os.path.dirname(os.path.abspath(__file__))
GETH = os.environ.get("GETH_BIN", "geth")  # core-geth 二进制路径
CHAIN_DIR = os.path.join(BASE, "testchain-resolver")
DAGDIR = os.environ.get("DAG_DIR", os.path.join(CHAIN_DIR, "dag"))
DATADIR = os.path.join(CHAIN_DIR, "data")
RPC = "http://127.0.0.1:18546"
CHAIN_ID = 20261298
ETHER = 10**18
GAS_PRICE = 2 * 10**9
NS_NODELOC = 0
NS_LOC = 1
ZERO = "0x" + "00" * 20

def test_account(name):
    return Account.from_key(keccak(f"nodeloc-local-test-{name}".encode()))

DEPLOYER = test_account("deployer")      # 部署者：只部署
USER = test_account("user")              # registrar 的 owner + treasury + claimSigner
ALICE = test_account("alice")
BOB = test_account("bob")
CAROL = test_account("carol")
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
    # EIP-712，与 test_registrar.py / names 页面 eth_signTypedData_v4 结构一致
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
    os.makedirs(CHAIN_DIR, exist_ok=True)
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
                         (BOB, 5000), (CAROL, 5000), (MALLORY, 5000)]
        },
        "number": "0x0", "gasUsed": "0x0",
        "parentHash": "0x" + "00" * 32,
    }
    genesis["config"]["chainId"] = CHAIN_ID
    genesis_path = os.path.join(CHAIN_DIR, "genesis.json")
    json.dump(genesis, open(genesis_path, "w"), indent=2)

    subprocess.run(["rm", "-rf", DATADIR], check=True)
    subprocess.run([GETH, "--datadir", DATADIR, "init", genesis_path],
                   check=True, capture_output=True, text=True)
    log = open(os.path.join(CHAIN_DIR, "geth.log"), "w")
    proc = subprocess.Popen([
        GETH, "--datadir", DATADIR, "--networkid", str(CHAIN_ID),
        "--http", "--http.addr", "127.0.0.1", "--http.port", "18546",
        "--http.api", "eth,net,web3",
        "--mine", "--miner.threads", "1", "--miner.etherbase", DEPLOYER.address,
        "--ethash.dagdir", DAGDIR, "--nodiscover", "--maxpeers", "0",
        "--ipcdisable", "--verbosity", "3",
    ], stdout=log, stderr=subprocess.STDOUT)
    try:
        for i in range(700):  # 首次要生成 epoch 0 DAG，约 5 分钟（复用 DAG_DIR 可跳过）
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

        # --- 部署 registrar + resolver ---
        reg_bytecode = open(os.path.join(BASE, "build", "NodeLocRegistrar.bin")).read().strip()
        reg_data = "0x" + reg_bytecode + abi_encode(
            ["address", "address", "address"],
            [USER.address, USER.address, USER.address]).hex()
        receipt = expect_ok("部署 NodeLocRegistrar", DEPLOYER, None, reg_data, gas=2_000_000)
        registrar = receipt["contractAddress"]

        res_bytecode = open(os.path.join(BASE, "build", "NodeLocResolver.bin")).read().strip()
        res_data = "0x" + res_bytecode + abi_encode(["address"], [registrar]).hex()
        receipt = expect_ok("部署 NodeLocResolver", DEPLOYER, None, res_data, gas=2_000_000)
        resolver = receipt["contractAddress"]
        deploy_gas = int(receipt["gasUsed"], 16)
        print(f"registrar {registrar} resolver {resolver} resolver 部署 gasUsed={deploy_gas}",
              flush=True)

        registrar_val = ""
        for _ in range(4):  # eth_call 偶发读到旧状态，重试
            registrar_val = call_addr(resolver, "registrar()", [], [])
            if registrar_val.lower() == registrar.lower():
                break
            time.sleep(3)
        record("registrar() 读数正确", registrar_val.lower() == registrar.lower(),
               f"registrar()={registrar_val}")

        # --- 准备域名：alice.nodeloc 归 ALICE，alice.loc 归 BOB ---
        deadline = int(time.time()) + 3600
        sig = voucher(registrar, "alice", ALICE.address, deadline, USER)
        expect_ok("认领 alice.nodeloc（alice）", ALICE, registrar,
                  call_data("claimIdentity(string,uint256,bytes)",
                            ["string", "uint256", "bytes"],
                            ["alice", deadline, bytes.fromhex(sig.removeprefix("0x"))]))
        expect_ok("注册 alice.loc（bob，付100）", BOB, registrar,
                  call_data("registerLoc(string)", ["string"], ["alice"]), 100 * ETHER)

        set_rec = lambda ns, label, url: call_data(
            "setRecord(uint8,string,string)", ["uint8", "string", "string"],
            [ns, label, url])

        def get_rec(ns, label):
            out = eth_call(resolver, call_data(
                "getRecord(uint8,string)", ["uint8", "string"], [ns, label]))
            return abi_decode(["string"], bytes.fromhex(out.removeprefix("0x")))[0]

        def record_of(ns, label):
            out = eth_call(resolver, call_data(
                "recordOf(uint8,string)", ["uint8", "string"], [ns, label]))
            url, setter, valid = abi_decode(
                ["string", "address", "bool"], bytes.fromhex(out.removeprefix("0x")))
            return url, setter, valid

        def expect_get(name, ns, label, expected):
            got = None
            for _ in range(4):  # eth_call 偶发读到旧状态，重试
                got = get_rec(ns, label)
                if got == expected:
                    break
                time.sleep(3)
            record(name, got == expected, f"getRecord={got!r}")

        # --- holder 设置 / 读取 ---
        expect_get("未设置时 getRecord 为空", NS_NODELOC, "alice", "")
        url, setter, valid = record_of(NS_NODELOC, "alice")
        record("未设置时 recordOf 为空/零地址/无效",
               url == "" and setter.lower() == ZERO and valid is False,
               f"recordOf=({url!r}, {setter}, {valid})")
        expect_get("未注册域名 getRecord 为空", NS_NODELOC, "nobody", "")

        receipt = expect_ok("holder 设置 alice.nodeloc URL", ALICE, resolver,
                            set_rec(NS_NODELOC, "alice", "https://example.com/alice"))
        topic0 = "0x" + keccak(b"RecordSet(uint8,string,address,string)").hex()
        logs = [l for l in receipt["logs"] if l["topics"][0].lower() == topic0]
        record("发出 RecordSet 事件（namespace/setter indexed 正确）",
               len(logs) == 1
               and int(logs[0]["topics"][1], 16) == NS_NODELOC
               and logs[0]["topics"][2][-40:].lower() == ALICE.address[2:].lower())
        expect_get("getRecord 读回已设 URL", NS_NODELOC, "alice",
                   "https://example.com/alice")
        url, setter, valid = record_of(NS_NODELOC, "alice")
        record("recordOf 返回 URL/setter/valid=true",
               url == "https://example.com/alice"
               and setter.lower() == ALICE.address.lower() and valid is True,
               f"recordOf=({url!r}, {setter}, {valid})")
        expect_ok("holder 改设 http:// URL", ALICE, resolver,
                  set_rec(NS_NODELOC, "alice", "http://example.com/alice"))
        expect_get("getRecord 读回 http URL", NS_NODELOC, "alice",
                   "http://example.com/alice")

        # --- 非 holder / 未注册被拒 ---
        expect_revert("非 holder 设置被拒（mallory 设 alice.nodeloc）",
                      MALLORY, resolver,
                      set_rec(NS_NODELOC, "alice", "https://evil.example.com/"),
                      send_onchain=True)
        expect_revert("alice.loc 的 holder 不能设 alice.nodeloc（命名空间独立鉴权）",
                      BOB, resolver,
                      set_rec(NS_NODELOC, "alice", "https://evil.example.com/"))
        expect_revert("未注册 .nodeloc 设置被拒", ALICE, resolver,
                      set_rec(NS_NODELOC, "nobody", "https://example.com/"))
        expect_revert("未注册 .loc 设置被拒", ALICE, resolver,
                      set_rec(NS_LOC, "nobody", "https://example.com/"))

        # --- URL 校验 ---
        expect_revert("javascript: URL 被拒", ALICE, resolver,
                      set_rec(NS_NODELOC, "alice", "javascript:alert(1)"),
                      send_onchain=True)
        expect_revert("ftp:// URL 被拒", ALICE, resolver,
                      set_rec(NS_NODELOC, "alice", "ftp://example.com/"))
        expect_revert("无 scheme URL 被拒", ALICE, resolver,
                      set_rec(NS_NODELOC, "alice", "example.com/alice"))
        expect_revert("大写 HTTP:// 被拒（须小写开头）", ALICE, resolver,
                      set_rec(NS_NODELOC, "alice", "HTTP://example.com/"))
        expect_revert("超长 URL（513 字符）被拒", ALICE, resolver,
                      set_rec(NS_NODELOC, "alice", "https://" + "a" * 505))
        url512 = "https://" + "a" * 504
        expect_ok("恰好 512 字符 URL 可设置", ALICE, resolver,
                  set_rec(NS_NODELOC, "alice", url512))
        expect_get("getRecord 读回 512 字符 URL", NS_NODELOC, "alice", url512)
        expect_ok("恢复普通 URL", ALICE, resolver,
                  set_rec(NS_NODELOC, "alice", "https://alice.example.com/"))

        # --- 清除记录 ---
        expect_ok("holder 清除记录（空字符串）", ALICE, resolver,
                  set_rec(NS_NODELOC, "alice", ""))
        expect_get("清除后 getRecord 为空", NS_NODELOC, "alice", "")
        url, setter, valid = record_of(NS_NODELOC, "alice")
        record("清除后 recordOf valid=false",
               url == "" and setter.lower() == ALICE.address.lower() and valid is False,
               f"recordOf=({url!r}, {setter}, {valid})")
        expect_ok("清除后可重新设置", ALICE, resolver,
                  set_rec(NS_NODELOC, "alice", "https://alice.example.com/"))
        expect_get("重新设置后 getRecord 生效", NS_NODELOC, "alice",
                   "https://alice.example.com/")

        # --- 转让后旧记录失效（.nodeloc） ---
        expect_ok("转让 alice.nodeloc alice→carol", ALICE, registrar,
                  call_data("transferIdentity(string,address)", ["string", "address"],
                            ["alice", CAROL.address]))
        expect_get("转让后旧记录失效，getRecord 为空", NS_NODELOC, "alice", "")
        url, setter, valid = record_of(NS_NODELOC, "alice")
        record("转让后 recordOf 保留旧值但 valid=false",
               url == "https://alice.example.com/"
               and setter.lower() == ALICE.address.lower() and valid is False,
               f"recordOf=({url!r}, {setter}, {valid})")
        expect_revert("转让后旧 holder 不能再设置", ALICE, resolver,
                      set_rec(NS_NODELOC, "alice", "https://alice.example.com/again"),
                      send_onchain=True)
        expect_ok("转让后新 holder 可设置", CAROL, resolver,
                  set_rec(NS_NODELOC, "alice", "https://carol.example.com/"))
        expect_get("新 holder 记录生效", NS_NODELOC, "alice",
                   "https://carol.example.com/")

        # --- 命名空间独立（.loc 与 .nodeloc 记录互不影响） ---
        expect_ok("bob 设置 alice.loc URL", BOB, resolver,
                  set_rec(NS_LOC, "alice", "https://loc.example.com/"))
        expect_get("alice.loc 记录生效", NS_LOC, "alice", "https://loc.example.com/")
        expect_get("alice.nodeloc 记录不受 .loc 影响", NS_NODELOC, "alice",
                   "https://carol.example.com/")
        expect_revert("alice.nodeloc holder 不能设 alice.loc", CAROL, resolver,
                      set_rec(NS_LOC, "alice", "https://evil.example.com/"))
        expect_revert("alice.loc holder 不能设 alice.nodeloc", BOB, resolver,
                      set_rec(NS_NODELOC, "alice", "https://evil.example.com/"))

        # --- 转让后旧记录失效（.loc；过期同理，resolveLoc 过期返回零地址） ---
        expect_ok("转让 alice.loc bob→alice", BOB, registrar,
                  call_data("transferLoc(string,address)", ["string", "address"],
                            ["alice", ALICE.address]))
        expect_get(".loc 转让后旧记录失效", NS_LOC, "alice", "")
        expect_revert(".loc 旧 holder 不能再设置", BOB, resolver,
                      set_rec(NS_LOC, "alice", "https://loc.example.com/again"))
        expect_ok(".loc 新 holder 可设置", ALICE, resolver,
                  set_rec(NS_LOC, "alice", "https://alice-loc.example.com/"))
        expect_get(".loc 新记录生效", NS_LOC, "alice",
                   "https://alice-loc.example.com/")

        # --- 非法 namespace 被拒 ---
        expect_revert("namespace=2 设置被拒", ALICE, resolver,
                      set_rec(2, "alice", "https://example.com/"), send_onchain=True)
        expect_revert("namespace=255 设置被拒", ALICE, resolver,
                      set_rec(255, "alice", "https://example.com/"))
        expect_revert("namespace=2 读取被拒", ALICE, resolver,
                      call_data("getRecord(uint8,string)", ["uint8", "string"],
                                [2, "alice"]))
        expect_revert("namespace=2 recordOf 被拒", ALICE, resolver,
                      call_data("recordOf(uint8,string)", ["uint8", "string"],
                                [2, "alice"]))

        passed = sum(1 for _, ok, _ in results if ok)
        print(f"\n=== {passed}/{len(results)} 通过；resolver 部署 gasUsed={deploy_gas} ===")
        json.dump({"registrar": registrar, "resolver": resolver,
                   "deploy_gas": deploy_gas,
                   "results": [{"name": n, "ok": ok, "detail": d} for n, ok, d in results]},
                  open(os.path.join(CHAIN_DIR, "test-results.json"), "w"),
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
