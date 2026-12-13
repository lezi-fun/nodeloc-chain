#!/usr/bin/env python3
"""NodeLoc 域名 DNS 服务器：让设备把 DNS 指向本服务后，
能直接解析 <label>.loc / <label>.nodeloc（链上已注册/已认领的）。

零依赖（仅 Python 标准库），UDP + TCP 53。

行为：
  - <label>.loc      查注册合约 resolveLoc + locExpiry，
                     已注册且未过期 -> A 记录指向网关 IP
  - <label>.nodeloc  查 resolveIdentity，已认领 -> A 记录指向网关 IP
  - 未注册/已过期     -> NXDOMAIN
  - 其他域名          -> REFUSED（绝不做开放递归解析，防放大攻击）
  - 已注册域名的 AAAA/其他类型 -> NOERROR 空应答（NODATA）

注意：本服务只答 .loc/.nodeloc，其余一律 REFUSED，所以不能当
设备的唯一 DNS 用（普通网站会解析失败）。用法见 README。

环境变量：
  RPC_URL           节点 JSON-RPC 地址（默认 http://127.0.0.1:8545）
  REGISTRAR_ADDRESS 注册合约地址（默认现行合约）
  GATEWAY_IP        A 记录指向的网关公网 IP（必填或用默认值）
  BIND / PORT       监听地址与端口（默认 0.0.0.0:53）
"""
import json
import os
import re
import socket
import struct
import sys
import threading
import time
import urllib.request

RPC_URL = os.environ.get("RPC_URL", "http://127.0.0.1:8545")
REGISTRAR_ADDRESS = os.environ.get(
    "REGISTRAR_ADDRESS", "0xbbb6ced77842c01a820cc04c698723166ca3889c")
GATEWAY_IP = os.environ.get("GATEWAY_IP", "156.254.7.27")
BIND = os.environ.get("BIND", "0.0.0.0")
PORT = int(os.environ.get("PORT", "53"))

CACHE_TTL = 60
RPC_TIMEOUT = 5
ANSWER_TTL = 60
ZERO_ADDRESS = "0x" + "0" * 40
LABEL_RE = re.compile(r"^[a-z0-9-]{3,32}$")
RESERVED = {
    "nodeloc", "admin", "official", "support", "root", "www",
    "api", "forum", "energy", "wallet", "help", "system",
}

SEL_RESOLVE_IDENTITY = "0xf5beea5c"  # resolveIdentity(string) -> address
SEL_RESOLVE_LOC = "0x228c5f58"       # resolveLoc(string) -> address
SEL_LOC_EXPIRY = "0x42442a83"        # locExpiry(string) -> uint64

# DNS rcode
NOERROR, FORMERR, NXDOMAIN, REFUSED = 0, 1, 3, 5
QTYPE_A = 1

_cache = {}
_cache_lock = threading.Lock()

# 简单限速：每源 IP 每秒最多 RATE_LIMIT 个查询，超限直接丢弃
RATE_LIMIT = 50
_rate = {}
_rate_lock = threading.Lock()


def rate_ok(ip):
    now = time.time()
    with _rate_lock:
        window, count = _rate.get(ip, (now, 0))
        if now - window >= 1.0:
            window, count = now, 0
        count += 1
        _rate[ip] = (window, count)
        if len(_rate) > 10000:  # 防内存膨胀
            _rate.clear()
        return count <= RATE_LIMIT


def _word(value):
    return value.to_bytes(32, "big")


def encode_string_arg(label):
    data = label.encode()
    pad = (32 - len(data) % 32) % 32
    return _word(32) + _word(len(data)) + data + b"\x00" * pad


def eth_call(selector, label):
    body = json.dumps({
        "jsonrpc": "2.0", "id": 1, "method": "eth_call",
        "params": [{"to": REGISTRAR_ADDRESS,
                    "data": selector + encode_string_arg(label).hex()},
                   "latest"],
    }).encode()
    req = urllib.request.Request(
        RPC_URL, data=body, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=RPC_TIMEOUT) as resp:
        result = json.load(resp)
    if "error" in result:
        raise RuntimeError(str(result["error"]))
    return bytes.fromhex(result["result"][2:])


def lookup(namespace, label):
    """返回 True=已注册有效，False=未注册/过期。带 60s 缓存。"""
    key = (namespace, label)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and now - hit[0] < CACHE_TTL:
            return hit[1]
    if namespace == "loc":
        raw = eth_call(SEL_RESOLVE_LOC, label)
        holder = "0x" + raw[-20:].hex() if len(raw) >= 20 else ZERO_ADDRESS
        valid = holder != ZERO_ADDRESS
        if valid:
            raw = eth_call(SEL_LOC_EXPIRY, label)
            expiry = int.from_bytes(raw[-8:], "big") if raw else 0
            valid = expiry > now
    else:
        raw = eth_call(SEL_RESOLVE_IDENTITY, label)
        holder = "0x" + raw[-20:].hex() if len(raw) >= 20 else ZERO_ADDRESS
        valid = holder != ZERO_ADDRESS
    with _cache_lock:
        if len(_cache) > 10000:
            _cache.clear()
        _cache[key] = (now, valid)
    return valid


def parse_question(data):
    """解析 DNS 报文头与第一个 question。返回 (txid, rd, qname, qtype,
    question_bytes) 或 None（格式错误）。"""
    if len(data) < 12:
        return None
    txid, flags, qdcount = struct.unpack(">HHH", data[:6])
    if qdcount != 1:
        return None
    rd = bool(flags & 0x0100)
    pos = 12
    labels = []
    while True:
        if pos >= len(data):
            return None
        length = data[pos]
        if length == 0:
            pos += 1
            break
        if length > 63 or pos + 1 + length > len(data):
            return None
        labels.append(data[pos + 1:pos + 1 + length])
        pos += 1 + length
    if pos + 4 > len(data):
        return None
    qtype, _qclass = struct.unpack(">HH", data[pos:pos + 4])
    question = data[12:pos + 4]
    try:
        qname = b".".join(labels).decode("ascii").lower()
    except UnicodeDecodeError:
        return None
    return txid, rd, qname, qtype, question


def build_response(txid, rd, rcode, question, answers):
    flags = 0x8400 | (0x0100 if rd else 0) | rcode  # QR + AA
    header = struct.pack(">HHHHHH", txid, flags, 1, len(answers), 0, 0)
    return header + question + b"".join(answers)


def a_answer(ip):
    return (b"\xc0\x0c" + struct.pack(">HHIH", QTYPE_A, 1, ANSWER_TTL, 4)
            + socket.inet_aton(ip))


def handle_query(data):
    parsed = parse_question(data)
    if parsed is None:
        return None
    txid, rd, qname, qtype, question = parsed
    parts = qname.split(".")
    if len(parts) != 2 or parts[1] not in ("loc", "nodeloc"):
        return build_response(txid, rd, REFUSED, question, [])
    label, namespace = parts
    if (not LABEL_RE.match(label) or label.startswith("-")
            or label.endswith("-") or label in RESERVED):
        return build_response(txid, rd, NXDOMAIN, question, [])
    try:
        valid = lookup(namespace, label)
    except Exception as e:
        sys.stderr.write(f"lookup {label}.{namespace} failed: {e}\n")
        return build_response(txid, rd, 2, question, [])  # SERVFAIL
    if not valid:
        return build_response(txid, rd, NXDOMAIN, question, [])
    if qtype == QTYPE_A:
        return build_response(txid, rd, NOERROR, question,
                              [a_answer(GATEWAY_IP)])
    return build_response(txid, rd, NOERROR, question, [])  # NODATA


def serve_udp(sock):
    while True:
        try:
            data, addr = sock.recvfrom(2048)
        except OSError:
            continue
        if not rate_ok(addr[0]):
            continue
        threading.Thread(target=_udp_reply, args=(sock, data, addr),
                         daemon=True).start()


def _udp_reply(sock, data, addr):
    try:
        resp = handle_query(data)
    except Exception as e:
        sys.stderr.write(f"udp handler error: {e}\n")
        return
    if resp is None:
        return
    if len(resp) > 512:  # 截断，引导客户端走 TCP，防放大
        resp = resp[:512]
        flags = struct.unpack(">H", resp[2:4])[0] | 0x0200  # TC
        resp = resp[:2] + struct.pack(">H", flags) + resp[4:]
    try:
        sock.sendto(resp, addr)
    except OSError:
        pass


def serve_tcp(sock):
    while True:
        try:
            conn, addr = sock.accept()
        except OSError:
            continue
        threading.Thread(target=_tcp_conn, args=(conn, addr),
                         daemon=True).start()


def _tcp_conn(conn, addr):
    try:
        conn.settimeout(5)
        while True:
            head = conn.recv(2)
            if len(head) < 2:
                return
            (length,) = struct.unpack(">H", head)
            if length > 4096 or not rate_ok(addr[0]):
                return
            data = b""
            while len(data) < length:
                chunk = conn.recv(length - len(data))
                if not chunk:
                    return
                data += chunk
            resp = handle_query(data)
            if resp is None:
                return
            conn.sendall(struct.pack(">H", len(resp)) + resp)
    except OSError:
        pass
    finally:
        conn.close()


def main():
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    udp.bind((BIND, PORT))
    tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    tcp.bind((BIND, PORT))
    tcp.listen(64)
    print(f"nodeloc dns listening on {BIND}:{PORT} udp+tcp "
          f"(gateway_ip={GATEWAY_IP}, rpc={RPC_URL})", flush=True)
    threading.Thread(target=serve_tcp, args=(tcp,), daemon=True).start()
    serve_udp(udp)


if __name__ == "__main__":
    main()
