#!/usr/bin/env python3
"""NodeLoc 域名 DNS 服务器：让设备把 DNS 指向本服务后，
能直接解析 <label>.loc / <label>.nodeloc（链上已注册/已认领的）。

零依赖（仅 Python 标准库），UDP + TCP 53。

行为：
  - <label>.loc      查注册合约 resolveLoc + locExpiry，
                     已注册且未过期 -> A 记录指向网关 IP
  - <label>.nodeloc  查 resolveIdentity，已认领 -> A 记录指向网关 IP
  - 未注册/已过期     -> NXDOMAIN
  - 其他域名          -> 转发公共 DNS（1.1.1.1 / 8.8.8.8 并行竞速）
                         并缓存（stale-while-revalidate），
                         可当设备唯一 DNS 用
  - 配置 DOMAIN_NFT_ADDRESS 后，按链上子域名和标准或自定义资源记录应答

转发即开放解析器，防滥用措施：每源 IP 限速、拒绝 ANY 查询、
UDP 响应截断 512 字节引导 TCP、响应大小与并发上限、本地后缀
（.local/.lan/.onion 等）不转发。日志只记周期统计，不记查询内容。

环境变量：
  RPC_URL           节点 JSON-RPC 地址（默认 http://127.0.0.1:8545）
  REGISTRAR_ADDRESS 注册合约地址（默认现行合约）
  GATEWAY_IP        A 记录指向的网关公网 IP（必填或用默认值）
  BIND / PORT       监听地址与端口（默认 0.0.0.0:53）
  UPSTREAMS         转发上游，逗号分隔（默认 1.1.1.1,8.8.8.8）
"""
import hashlib
import json
import os
import re
import socket
import struct
import sys
import threading
import time
import urllib.request

if __package__:
    from .zone_records import NOT_RECORDS, ZoneStore, wire_name, external_answers
else:
    from zone_records import NOT_RECORDS, ZoneStore, wire_name, external_answers

RPC_URL = os.environ.get("RPC_URL", "http://127.0.0.1:8545")
REGISTRAR_ADDRESS = os.environ.get(
    "REGISTRAR_ADDRESS", "0xbbb6ced77842c01a820cc04c698723166ca3889c")
GATEWAY_IP = os.environ.get("GATEWAY_IP", "156.254.7.27")
BIND = os.environ.get("BIND", "0.0.0.0")
PORT = int(os.environ.get("PORT", "53"))
UPSTREAMS = [s.strip() for s in
             os.environ.get("UPSTREAMS", "1.1.1.1,8.8.8.8").split(",")
             if s.strip()]
UPSTREAM_TIMEOUT = 2.0       # 上游竞速总超时（秒）
# 2026-12-15 种子机实测中位延迟：1.1.1.1 4.9ms、8.8.8.8 9.2ms
# （尾部偶有 60-90ms）、223.5.5.5 23ms、114 35ms、9.9.9.9 35ms、
# 119.29.29.29 61ms。默认取最快两个并行竞速，取先回的。
FORWARD_CACHE_MAX_TTL = 300  # 转发缓存 TTL 封顶（秒）
STALE_GRACE = 600            # 过期后 stale-while-revalidate 宽限（秒）
FORWARD_CACHE_MAX = 10000    # 转发缓存条目上限
MAX_RESPONSE = 8192          # 转发响应大小上限（字节），超限丢弃
MAX_CONCURRENT = 128         # 同时处理的查询上限
# 本地/特殊后缀不转发（隐私 + 无意义）
LOCAL_SUFFIXES = {"local", "lan", "home", "internal", "intranet",
                  "corp", "onion", "invalid", "test", "example"}

CACHE_TTL_POSITIVE = 300     # 已注册域名链上查询缓存（秒）
CACHE_TTL_NEGATIVE = 30      # 未注册缓存短一点，新注册尽快生效
RPC_TIMEOUT = 5
ANSWER_TTL = 300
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
NOERROR, FORMERR, SERVFAIL, NXDOMAIN, REFUSED = 0, 1, 2, 3, 5
QTYPE_A = 1
QTYPE_ANY = 255
QCLASS_IN = 1

_cache = {}
_cache_lock = threading.Lock()

# 转发缓存：key -> (存入时间, 过期时间, 响应字节, [(ttl偏移, 原始ttl)])
_fwd_cache = {}
_fwd_cache_lock = threading.Lock()

# 并发上限
_slots = threading.BoundedSemaphore(MAX_CONCURRENT)

# 周期统计（不记查询内容）
_stats = {"local": 0, "forwarded": 0, "cache_hit": 0,
          "refused": 0, "rate_limited": 0, "upstream_fail": 0}
_stats_lock = threading.Lock()


def bump(name):
    with _stats_lock:
        _stats[name] += 1


def stats_loop():
    while True:
        time.sleep(300)
        with _stats_lock:
            snapshot = dict(_stats)
            for k in _stats:
                _stats[k] = 0
        print(f"dns stats 5m: {snapshot}", flush=True)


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


def rpc(method, params):
    data = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode()
    req = urllib.request.Request(RPC_URL, data=data, headers={"Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=RPC_TIMEOUT) as response:
        return json.loads(response.read(70000))["result"]


nft = os.environ.get("DOMAIN_NFT_ADDRESS", "").strip()
zones = ZoneStore(nft, REGISTRAR_ADDRESS, rpc) if nft else None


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
    """返回 True=已注册有效，False=未注册/过期。
    正缓存 300s、负缓存 30s。"""
    key = (namespace, label)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit:
            ttl = CACHE_TTL_POSITIVE if hit[1] else CACHE_TTL_NEGATIVE
            if now - hit[0] < ttl:
                return hit[1]
    if namespace == "loc":
        # resolveLoc 与 locExpiry 并行查，冷查少一次 RPC 往返
        out = {}

        def call(name, selector):
            try:
                out[name] = eth_call(selector, label)
            except Exception as exc:  # noqa: BLE001
                out[name] = exc

        threads = [threading.Thread(target=call, args=("holder",
                                                       SEL_RESOLVE_LOC)),
                   threading.Thread(target=call, args=("expiry",
                                                       SEL_LOC_EXPIRY))]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        for value in out.values():
            if isinstance(value, Exception):
                raise value
        raw = out["holder"]
        holder = "0x" + raw[-20:].hex() if len(raw) >= 20 else ZERO_ADDRESS
        expiry = (int.from_bytes(out["expiry"][-8:], "big")
                  if out["expiry"] else 0)
        valid = holder != ZERO_ADDRESS and expiry > now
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
    qclass, question_bytes) 或 None（格式错误）。"""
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
        part = data[pos + 1:pos + 1 + length]
        if b'.' in part or pos + length - 10 > 255:
            return None
        labels.append(part)
        pos += 1 + length
    if pos + 4 > len(data):
        return None
    qtype, qclass = struct.unpack(">HH", data[pos:pos + 4])
    question = data[12:pos + 4]
    try:
        qname = b".".join(labels).decode("ascii").lower()
    except UnicodeDecodeError:
        return None
    return txid, rd, qname, qtype, qclass, question


def build_response(txid, rd, rcode, question, answers):
    flags = 0x8400 | (0x0100 if rd else 0) | rcode  # QR + AA
    header = struct.pack(">HHHHHH", txid, flags, 1, len(answers), 0, 0)
    return header + question + b"".join(answers)


def a_answer(ip):
    return (b"\xc0\x0c" + struct.pack(">HHIH", QTYPE_A, 1, ANSWER_TTL, 4)
            + socket.inet_aton(ip))


def _skip_name(data, pos):
    """跳过 DNS 名字（处理压缩指针），返回结束位置或 None。"""
    while True:
        if pos >= len(data):
            return None
        length = data[pos]
        if length == 0:
            return pos + 1
        if length & 0xC0 == 0xC0:
            return pos + 2 if pos + 2 <= len(data) else None
        if length > 63 or pos + 1 + length > len(data):
            return None
        pos += 1 + length


def ttl_offsets(data):
    """返回响应中所有 RR 的 (ttl字段偏移, ttl值) 列表；解析失败返回
    None。OPT 伪记录（type 41）的 TTL 字段是扩展 rcode/flags，
    不计入。"""
    if len(data) < 12:
        return None
    qd, an, ns, ar = struct.unpack(">HHHH", data[4:12])
    pos = 12
    for _ in range(qd):
        pos = _skip_name(data, pos)
        if pos is None or pos + 4 > len(data):
            return None
        pos += 4
    out = []
    for _ in range(an + ns + ar):
        pos = _skip_name(data, pos)
        if pos is None or pos + 10 > len(data):
            return None
        rtype, _rclass, ttl, rdlen = struct.unpack(
            ">HHIH", data[pos:pos + 10])
        if rtype != 41:  # OPT
            out.append((pos + 4, ttl))
        pos += 10 + rdlen
        if pos > len(data):
            return None
    return out


def _rewrite_ttls(resp, offsets, elapsed):
    """把各 RR 的 TTL 改为 min(原始, 封顶) - 已缓存时长。"""
    buf = bytearray(resp)
    for off, ttl in offsets:
        new = max(0, min(ttl, FORWARD_CACHE_MAX_TTL) - int(elapsed))
        buf[off:off + 4] = struct.pack(">I", new)
    return bytes(buf)


def _upstream_udp(server, query):
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        sock.settimeout(UPSTREAM_TIMEOUT)
        sock.connect((server, 53))
        sock.send(query)
        while True:
            data = sock.recv(65535)
            if len(data) >= 2 and data[:2] == query[:2]:
                return data
    finally:
        sock.close()


def _upstream_tcp(server, query):
    with socket.create_connection((server, 53),
                                  timeout=UPSTREAM_TIMEOUT) as sock:
        sock.sendall(struct.pack(">H", len(query)) + query)
        head = b""
        while len(head) < 2:
            chunk = sock.recv(2 - len(head))
            if not chunk:
                raise OSError("upstream tcp closed")
            head += chunk
        (length,) = struct.unpack(">H", head)
        data = b""
        while len(data) < length:
            chunk = sock.recv(length - len(data))
            if not chunk:
                raise OSError("upstream tcp closed")
            data += chunk
        return data


def _edns_do_bit(data):
    """查询 additional 里 OPT 记录的 DO（DNSSEC OK）位。"""
    if len(data) < 12:
        return False
    qd, an, ns, ar = struct.unpack(">HHHH", data[4:12])
    pos = 12
    for _ in range(qd):
        pos = _skip_name(data, pos)
        if pos is None or pos + 4 > len(data):
            return False
        pos += 4
    for _ in range(an + ns + ar):
        pos = _skip_name(data, pos)
        if pos is None or pos + 10 > len(data):
            return False
        rtype, _rclass, ttl, rdlen = struct.unpack(
            ">HHIH", data[pos:pos + 10])
        if rtype == 41:  # OPT：TTL 低 16 位 flags，DO 是 0x8000
            return bool(ttl & 0x8000)
        pos += 10 + rdlen
        if pos > len(data):
            return False
    return False


_refreshing = set()
_refreshing_lock = threading.Lock()


def _race_upstreams(data):
    """同时问所有上游，取先回的；UDP 截断时对胜出上游改走 TCP。"""
    results = {}
    done = threading.Event()

    def ask(server):
        try:
            resp = _upstream_udp(server, data)
            if len(resp) >= 4 and struct.unpack(">H", resp[2:4])[0] & 0x0200:
                resp = _upstream_tcp(server, data)
            results[server] = resp
        except OSError:
            results[server] = None
        done.set()

    threads = [threading.Thread(target=ask, args=(s,), daemon=True)
               for s in UPSTREAMS]
    for t in threads:
        t.start()
    deadline = time.time() + UPSTREAM_TIMEOUT + 1
    while time.time() < deadline:
        done.wait(max(0, deadline - time.time()))
        done.clear()
        for resp in results.values():
            if resp:
                return resp
        if len(results) >= len(UPSTREAMS):
            return None
    return None


def _fetch_and_cache(key, data):
    resp = _race_upstreams(data)
    if resp is None or len(resp) < 12 or len(resp) > MAX_RESPONSE:
        return None
    offsets = ttl_offsets(resp)
    if offsets:
        lifetime = min(min(ttl for _off, ttl in offsets),
                       FORWARD_CACHE_MAX_TTL)
        if lifetime > 0:
            now = time.time()
            with _fwd_cache_lock:
                if len(_fwd_cache) >= FORWARD_CACHE_MAX:
                    _fwd_cache.clear()
                _fwd_cache[key] = (now, now + lifetime, resp, offsets)
            resp = _rewrite_ttls(resp, offsets, 0)
    return resp


def _background_refresh(key, data):
    with _refreshing_lock:
        if key in _refreshing:
            return
        _refreshing.add(key)

    def run():
        try:
            _fetch_and_cache(key, data)
        finally:
            with _refreshing_lock:
                _refreshing.discard(key)

    threading.Thread(target=run, daemon=True).start()


def forward(data, txid, rd, question, qname="", qtype=0, qclass=1):
    """普通域名转发到公共 DNS：缓存 + stale-while-revalidate +
    上游并行竞速。返回响应字节。"""
    # 缓存 key 规范化（qname/qtype/qclass/RD/CD/DO），忽略 EDNS
    # cookie 等每查询随机字段，否则缓存永远不命中
    flags = struct.unpack(">H", data[2:4])[0]
    key = hashlib.sha256(
        f"{qname}|{qtype}|{qclass}|{bool(flags & 0x0100)}|"
        f"{bool(flags & 0x0010)}|{_edns_do_bit(data)}".encode()).digest()
    now = time.time()
    with _fwd_cache_lock:
        hit = _fwd_cache.get(key)
    if hit and now < hit[1]:
        bump("cache_hit")
        resp = _rewrite_ttls(hit[2], hit[3], now - hit[0])
        return struct.pack(">H", txid) + resp[2:]
    if hit and now < hit[1] + STALE_GRACE:
        # 过期宽限期内先返回旧值（TTL 给 30s），后台刷新
        bump("cache_hit")
        _background_refresh(key, data)
        buf = bytearray(hit[2])
        for off, _ttl in hit[3]:
            buf[off:off + 4] = struct.pack(">I", 30)
        return struct.pack(">H", txid) + bytes(buf[2:])
    resp = _fetch_and_cache(key, data)
    if resp is None:
        bump("upstream_fail")
        return build_response(txid, rd, SERVFAIL, question, [])
    bump("forwarded")
    return resp


def follow_external(name, kind):
    if name.split(".")[-1] in LOCAL_SUFFIXES | {"loc", "nodeloc"}:
        return []
    txid = int.from_bytes(os.urandom(2), "big")
    question = wire_name(name) + struct.pack(">HH", kind, 1)
    query = struct.pack(">HHHHHH", txid, 0x0100, 1, 0, 0, 0) + question
    reply = forward(query, txid, True, question, name, kind, 1)
    return external_answers(reply, txid, name, kind)


def handle_query(data):
    parsed = parse_question(data)
    if parsed is None:
        return None
    txid, rd, qname, qtype, qclass, question = parsed
    if qtype == QTYPE_ANY or qclass != QCLASS_IN:
        bump("refused")
        return build_response(txid, rd, REFUSED, question, [])
    parts = qname.split(".") if qname else []
    if parts and parts[-1] in ("loc", "nodeloc"):
        bump("local")
        if zones:
            if qtype in NOT_RECORDS:
                return build_response(txid, rd, REFUSED, question, [])
            try:
                code, answers = zones.answer(qname, qtype, GATEWAY_IP, follow_external)
                return build_response(txid, rd, code, question, answers)
            except Exception:
                return build_response(txid, rd, SERVFAIL, question, [])
        if len(parts) != 2:
            return build_response(txid, rd, NXDOMAIN, question, [])
        label, namespace = parts
        if (not LABEL_RE.match(label) or label.startswith("-")
                or label.endswith("-") or label in RESERVED):
            return build_response(txid, rd, NXDOMAIN, question, [])
        try:
            valid = lookup(namespace, label)
        except Exception:
            return build_response(txid, rd, SERVFAIL, question, [])
        if not valid:
            return build_response(txid, rd, NXDOMAIN, question, [])
        if qtype == QTYPE_A:
            return build_response(txid, rd, NOERROR, question,
                                  [a_answer(GATEWAY_IP)])
        return build_response(txid, rd, NOERROR, question, [])  # NODATA
    if not parts or parts[-1] in LOCAL_SUFFIXES:
        bump("refused")
        return build_response(txid, rd, REFUSED, question, [])
    return forward(data, txid, rd, question, qname, qtype, qclass)


def serve_udp(sock):
    while True:
        try:
            data, addr = sock.recvfrom(2048)
        except OSError:
            continue
        if not rate_ok(addr[0]):
            bump("rate_limited")
            continue
        if not _slots.acquire(blocking=False):
            continue  # 并发已满，丢弃
        threading.Thread(target=_udp_reply, args=(sock, data, addr),
                         daemon=True).start()


def _udp_reply(sock, data, addr):
    try:
        try:
            resp = handle_query(data)
        except Exception:
            return
        if resp is None:
            return
        if len(resp) > 512:  # 截断为仅 question + TC，引导走 TCP
            parsed = parse_question(resp)
            if parsed is None:
                return
            txid, rd, _qname, _qtype, _qclass, question = parsed
            orig_flags = struct.unpack(">H", resp[2:4])[0]
            flags = (0x8400 | 0x0200 | (0x0100 if rd else 0)
                     | (orig_flags & 0x008F))  # 保留 RA + rcode
            resp = (struct.pack(">HHHHHH", txid, flags, 1, 0, 0, 0)
                    + question)
        try:
            sock.sendto(resp, addr)
        except OSError:
            pass
    finally:
        _slots.release()


def serve_tcp(sock):
    while True:
        try:
            conn, addr = sock.accept()
        except OSError:
            continue
        threading.Thread(target=_tcp_conn, args=(conn, addr),
                         daemon=True).start()


def _tcp_conn(conn, addr):
    if not _slots.acquire(blocking=False):
        conn.close()
        return
    try:
        conn.settimeout(5)
        while True:
            head = conn.recv(2)
            if len(head) < 2:
                return
            (length,) = struct.unpack(">H", head)
            if length > 4096:
                return
            if not rate_ok(addr[0]):
                bump("rate_limited")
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
        _slots.release()
        conn.close()


def main():
    if zones:
        print("NodeLoc DNS zone", zones.contract(), flush=True)
    udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    udp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    udp.bind((BIND, PORT))
    tcp = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    tcp.bind((BIND, PORT))
    tcp.listen(64)
    print(f"nodeloc dns listening on {BIND}:{PORT} udp+tcp "
          f"(gateway_ip={GATEWAY_IP}, rpc={RPC_URL}, "
          f"upstreams={','.join(UPSTREAMS)})", flush=True)
    threading.Thread(target=stats_loop, daemon=True).start()
    threading.Thread(target=serve_tcp, args=(tcp,), daemon=True).start()
    serve_udp(udp)


if __name__ == "__main__":
    main()
