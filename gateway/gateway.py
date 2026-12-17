#!/usr/bin/env python3
"""NodeLoc 域名解析网关：把 xxx.nodeloc / xxx.loc 映射到链上记录的主页链接。

零依赖（仅 Python 标准库）。部署形态：反向代理把通配符域名
*.nloc.cc（兼容旧 *.loc.lezi.chat / *.nodeloc.lezi.chat）
转发到本服务，本服务按 Host 头
取出 label 与命名空间，查注册合约的持有者，再查 Resolver 合约的
映射：alice.loc -> alice.nloc.cc；alice.nodeloc -> alice_nl.nloc.cc。
URL 记录：有有效记录则 302 跳转，没有则返回状态页（已注册未设置 /
未认领 / 未注册 / 已过期）。

环境变量：
  RPC_URL           节点 JSON-RPC 地址（默认 http://127.0.0.1:8545）
  REGISTRAR_ADDRESS 注册合约地址（默认现行合约）
  RESOLVER_ADDRESS  默认使用与注册合约配套的 Resolver，显式留空关闭跳转
  DOMAIN_NFT_ADDRESS  可选，已核验的 ERC-721 域名合约地址
  BIND / PORT       监听地址与端口（默认 127.0.0.1:18081）
  NAMES_URL         域名管理页地址（默认 https://nloc.cc/names）
  EXPLORER_URL      区块浏览器地址（默认 https://explorer.nloc.cc）

Resolver 接口（独立合约）：getRecord(uint8 namespace, string label)
returns (string)，namespace 0 = .nodeloc，1 = .loc；仅当记录设置者
仍为域名当前持有者时返回 URL，否则返回空串。
"""
import html
import ipaddress
from pathlib import Path
from urllib.parse import quote
import http.client
import json
import os
import re
import sys
import threading
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone, timedelta
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qsl, urlencode, urlparse

RPC_URL = os.environ.get("RPC_URL", "http://127.0.0.1:8545")
# See contracts/deployment-resolver.json. A custom registrar needs its own resolver.
DEFAULT_REGISTRAR = "0xbbb6ced77842c01a820cc04c698723166ca3889c"
DEFAULT_RESOLVER = "0x10f01e288c4bbb4937b048cdc114df23b720aa8b"
REGISTRAR_ADDRESS = os.environ.get("REGISTRAR_ADDRESS", DEFAULT_REGISTRAR)
RESOLVER_ADDRESS = os.environ.get(
    "RESOLVER_ADDRESS", DEFAULT_RESOLVER if REGISTRAR_ADDRESS.lower() == DEFAULT_REGISTRAR else ""
).strip()
DOMAIN_NFT_ADDRESS = os.environ.get("DOMAIN_NFT_ADDRESS", "").strip()
BIND = os.environ.get("BIND", "127.0.0.1")
PORT = int(os.environ.get("PORT", "18081"))
NAMES_URL = os.environ.get("NAMES_URL", "https://nloc.cc/names")
EXPLORER_URL = os.environ.get("EXPLORER_URL", "https://explorer.nloc.cc")

CACHE_TTL = 15  # 秒；短缓存防刷 RPC，记录变更最多延迟这么久生效
RPC_TIMEOUT = 8
MAX_URL_LEN = 512
ZERO_ADDRESS = "0x" + "0" * 40
CST = timezone(timedelta(hours=8))

# 函数选择器 = keccak256(函数签名) 前 4 字节。开发时用纯 Python
# Keccak-256 实现算好后硬编码（hashlib.sha3_256 是 NIST SHA3，
# 不是 Keccak，不能用来算选择器）；运行时零依赖。
# 已用已知向量校验实现（keccak256("")、transfer/balanceOf 选择器），
# 并对链上注册合约实测：priceOf/resolveLoc/locExpiry 均正常返回。
SEL_RESOLVE_IDENTITY = "0xf5beea5c"  # resolveIdentity(string) -> address
SEL_RESOLVE_LOC = "0x228c5f58"       # resolveLoc(string) -> address
SEL_LOC_EXPIRY = "0x42442a83"        # locExpiry(string) -> uint64
SEL_PRICE_OF = "0xab9a78df"          # priceOf(string) -> uint256
SEL_INSPECT = "0x571708f8"           # inspect(uint8,string,address)
SEL_GET_RECORD = "0x6927a30a"        # getRecord(uint8,string) -> string

# 与注册合约构造函数一致的保留名，两个命名空间都不可注册。
RESERVED = {
    "nodeloc", "admin", "official", "support", "root", "www",
    "api", "forum", "energy", "wallet", "help", "system",
}
LABEL_RE = re.compile(r"^[a-z0-9-]{3,32}$")
# 映射：alice.loc -> alice.nloc.cc；alice.nodeloc -> alice_nl.nloc.cc
# （下划线区分身份名；链上 label 不含下划线，无歧义。含连字符的
# alice-nl.nloc.cc 是 alice-nl.loc，不要误判）。
# 兼容旧形式 alice.loc.lezi.chat / alice.nodeloc.lezi.chat；
# .localhost 后缀便于本地测试（alice.localhost / alice_nl.localhost）。
HOST_NL_RE = re.compile(r"^([^.]+)_nl\.(?:nloc\.cc|localhost)$")
HOST_LOC_RE = re.compile(r"^([^.]+)\.(?:nloc\.cc|localhost)$")
HOST_OLD_RE = re.compile(r"^([^.]+)\.(nodeloc|loc)\.(?:lezi\.chat|localhost)$")
# 直达形式：设备 DNS 指向 NodeLoc DNS 服务器时，浏览器直接访问
# alice.loc / alice.nodeloc，Host 即链上域名本身（仅 HTTP，无合法证书）。
HOST_DIRECT_RE = re.compile(r"^([^.]+)\.(nodeloc|loc)$")
ROOT_HOSTS = {"nloc.cc", "app.nloc.cc", "www.nloc.cc", "explorer.nloc.cc",
              "browser.nloc.cc", "rpc.nloc.cc", "rpc2.nloc.cc"}
ADDRESS_RE = re.compile(r"^0x[0-9a-fA-F]{40}$")


ZONE_ADDRESS = ""
zone_codec = None


def _check_config():
    global ZONE_ADDRESS, zone_codec
    if not ADDRESS_RE.match(REGISTRAR_ADDRESS):
        raise SystemExit(f"REGISTRAR_ADDRESS 不是合法地址: {REGISTRAR_ADDRESS!r}")
    if RESOLVER_ADDRESS and not ADDRESS_RE.match(RESOLVER_ADDRESS):
        raise SystemExit(f"RESOLVER_ADDRESS 不是合法地址: {RESOLVER_ADDRESS!r}")
    if DOMAIN_NFT_ADDRESS:
        if not ADDRESS_RE.fullmatch(DOMAIN_NFT_ADDRESS) or not RESOLVER_ADDRESS:
            raise SystemExit("NFT 需要有效的域名合约地址和解析合约地址")
        if (decode_address(eth_call(DOMAIN_NFT_ADDRESS, "0x2b20e397")) != REGISTRAR_ADDRESS.lower()
                or decode_address(eth_call(DOMAIN_NFT_ADDRESS, "0x04f3bcec")) != RESOLVER_ADDRESS.lower()):
            raise SystemExit("NFT 合约关联的注册或解析合约与本地配置不一致")
        zone = decode_address(eth_call(DOMAIN_NFT_ADDRESS, "0xf310b985"))
        if decode_address(eth_call(zone, "0x67e828bf")) != DOMAIN_NFT_ADDRESS.lower():
            raise SystemExit("DNS 合约绑定错误")
        # Only deployments with an enabled zone need the shared ABI decoder.
        sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "dns"))
        try:
            import zone_records as codec
        finally:
            sys.path.pop(0)
        ZONE_ADDRESS, zone_codec = zone, codec
    for name, url in (("NAMES_URL", NAMES_URL), ("EXPLORER_URL", EXPLORER_URL)):
        if urlparse(url).scheme not in ("http", "https"):
            raise SystemExit(f"{name} 必须是 http/https 地址: {url!r}")


# ----------------------------------------------------------------------
# ABI 编解码（手写，仅 string / uint8 参数与 address / uint / string 返回）
# ----------------------------------------------------------------------

def _word(value):
    return value.to_bytes(32, "big")


def encode_string_arg(label):
    """单个 string 参数的 ABI 编码（不含选择器）。"""
    data = label.encode()
    pad = (32 - len(data) % 32) % 32
    return _word(32) + _word(len(data)) + data + b"\x00" * pad


def encode_uint8_string_args(namespace, label):
    """(uint8, string) 参数的 ABI 编码（不含选择器）。"""
    data = label.encode()
    pad = (32 - len(data) % 32) % 32
    return _word(namespace) + _word(64) + _word(len(data)) + data + b"\x00" * pad


class RpcError(Exception):
    pass


def eth_call(to, data_hex):
    """eth_call 并返回原始返回字节；传输错误重试一次，RPC 错误直接抛。"""
    body = json.dumps({
        "jsonrpc": "2.0", "id": 1, "method": "eth_call",
        "params": [{"to": to, "data": data_hex}, "latest"],
    }).encode()
    last_err = None
    for _ in range(2):
        try:
            req = urllib.request.Request(
                RPC_URL, data=body,
                headers={"Content-Type": "application/json",
                         "User-Agent": "nodeloc-gateway/1.0"})
            with urllib.request.urlopen(req, timeout=RPC_TIMEOUT) as resp:
                payload = resp.read()
            break
        except http.client.IncompleteRead as e:
            # 响应体被截断时，若已收到的部分本身是完整 JSON 就直接用。
            try:
                payload = e.partial
                json.loads(payload)
                break
            except Exception:
                last_err = e
        except (urllib.error.URLError, OSError) as e:
            last_err = e
    else:
        raise RpcError(f"RPC 请求失败: {last_err}")
    try:
        data = json.loads(payload)
    except ValueError as e:
        raise RpcError(f"RPC 返回非 JSON: {e}")
    if "error" in data:
        raise RpcError(f"RPC 错误: {data['error']}")
    result = data.get("result")
    if not isinstance(result, str) or not result.startswith("0x"):
        raise RpcError(f"RPC 返回异常: {result!r}")
    try:
        return bytes.fromhex(result[2:])
    except ValueError:
        raise RpcError("RPC 返回非 hex")


def decode_address(raw):
    if len(raw) < 32:
        raise RpcError("address 返回长度不足")
    return "0x" + raw[12:32].hex()


def decode_uint(raw):
    if len(raw) < 32:
        raise RpcError("uint 返回长度不足")
    return int.from_bytes(raw[:32], "big")


def decode_string(raw, field=0):
    if len(raw) < 64:
        raise RpcError("string 返回长度不足")
    offset = int.from_bytes(raw[field:field + 32], "big")
    if offset + 32 > len(raw):
        raise RpcError("string 偏移越界")
    length = int.from_bytes(raw[offset:offset + 32], "big")
    if length > 4096 or offset + 32 + length > len(raw):
        raise RpcError("string 长度越界")
    try:
        return raw[offset + 32:offset + 32 + length].decode("utf-8")
    except UnicodeDecodeError:
        raise RpcError("string 不是合法 UTF-8")


def call_string_arg(selector, label):
    return eth_call(REGISTRAR_ADDRESS,
                    selector + encode_string_arg(label).hex())


# ----------------------------------------------------------------------
# 链上查询 + 短缓存
# ----------------------------------------------------------------------

_cache = {}
_cache_lock = threading.Lock()


def zone_target(route, rows):
    if route == "dns":
        for kind in (1, 28):
            for host, rtype, _priority, _ttl, data in rows:
                if host or rtype != kind:
                    continue
                ip = ipaddress.ip_address(data)
                if (not ip.is_global or ip.is_multicast or ip.is_reserved or
                        (ip.version == 6 and (ip not in ipaddress.ip_network("2000::/3")
                                              or ip.sixtofour or ip.teredo))):
                    continue
                return f"http://{ip}/" if kind == 1 else f"http://[{ip}]/"
        raise ValueError("no public apex address")
    m = re.fullmatch(r"(ipns|ipfs|ar)://([^/?#]+)(.*)", route)
    if not m or re.search(r'[\x00-\x1f\x7f\\]', route):
        raise ValueError("bad Web3 URI")
    scheme, key, path = m.groups()
    cid = re.fullmatch(r"Qm[1-9A-HJ-NP-Za-km-z]{44}|[bB][a-zA-Z2-7]{20,120}|z[1-9A-HJ-NP-Za-km-z]{20,120}", key)
    if scheme == "ar":
        if not re.fullmatch(r"[a-zA-Z0-9_-]{43}", key):
            raise ValueError("bad Arweave ID")
    elif scheme == "ipfs":
        if not cid:
            raise ValueError("bad CID")
    elif not cid and not re.fullmatch(r"[kK][a-zA-Z0-9]{20,120}|12D3KooW[1-9A-HJ-NP-Za-km-z]{44}", key):
        if len(key) > 253 or "." not in key or not all(
                re.fullmatch(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?", part)
                for part in key.split(".")):
            raise ValueError("bad IPNS name")
    for part in re.split(r"[?#]", path)[0].split("/"):
        if (re.sub("%2e", ".", part.lower()) in (".", "..") or
                re.search("%2f|%5c", part.lower())):
            raise ValueError("bad path")
    base = "https://arweave.net/" if scheme == "ar" else f"https://dweb.link/{scheme}/"
    return base + key + quote(path, safe="/:@-._~!$&'()*+,;=%?#[]")


def lookup(namespace, label):
    """返回 dict(holder, expiry, price_wei, record_url, record_invalid)。

    namespace: "nodeloc"（身份名）或 "loc"（抢注名）。
    holder 为零地址表示未认领/未注册/已过期（resolveLoc 过期返回零）。
    """
    key = (namespace, label)
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > now:
            return hit[1]

    if namespace == "nodeloc":
        holder = decode_address(call_string_arg(SEL_RESOLVE_IDENTITY, label))
        expiry = 0
    else:
        holder = decode_address(call_string_arg(SEL_RESOLVE_LOC, label))
        expiry = decode_uint(call_string_arg(SEL_LOC_EXPIRY, label))

    record_url = ""
    record_invalid = False
    cache_until = now + CACHE_TTL
    if holder != ZERO_ADDRESS and RESOLVER_ADDRESS:
        ns_id = 0 if namespace == "nodeloc" else 1
        if DOMAIN_NFT_ADDRESS:
            args = _word(ns_id) + _word(96) + _word(0) + encode_string_arg(label)[32:]
            info = eth_call(DOMAIN_NFT_ADDRESS, SEL_INSPECT + args.hex())
            if len(info) != 128:
                raise RpcError("NFT 合约返回长度异常")
            # Migrated names are held by a vault in V1. Show the ERC-721 owner.
            holder = decode_address(info)
        args = encode_uint8_string_args(ns_id, label).hex()
        route = ""
        if ZONE_ADDRESS:
            raw = eth_call(ZONE_ADDRESS, "0xe54354dd" + args)
            if decode_address(raw) != holder:
                raise RpcError("域名状态已变化")
            try:
                _, end, rows = zone_codec.decode_zone(raw)
                if end:
                    cache_until = min(cache_until, end)
                route = decode_string(raw, 128)
            except ValueError as err:
                raise RpcError("DNS 合约返回格式错误") from err
        if route:
            try:
                url = zone_target(route, rows)
            except ValueError:
                url, record_invalid = "", True
        else:
            url = decode_string(eth_call(RESOLVER_ADDRESS, SEL_GET_RECORD + args))
        if url:
            if valid_record_url(url) and not points_to_self(url, namespace, label):
                record_url = url
            else:
                record_invalid = True

    price_wei = None
    if holder == ZERO_ADDRESS and namespace == "loc":
        try:
            price_wei = decode_uint(call_string_arg(SEL_PRICE_OF, label))
        except RpcError:
            # priceOf 是纯函数分档价（3 字符 1000 / 4 字符 500 / 5+ 字符
            # 100 NLOC），链上查不到时用本地分档兜底，不让整页失败。
            tier = {3: 1000, 4: 500}.get(len(label), 100)
            price_wei = tier * 10 ** 18

    result = {
        "holder": holder,
        "expiry": expiry,
        "price_wei": price_wei,
        "record_url": record_url,
        "record_invalid": record_invalid,
    }
    with _cache_lock:
        if len(_cache) > 10000:
            _cache.clear()
        _cache[key] = (min(cache_until, expiry) if expiry and holder != ZERO_ADDRESS else cache_until, result)
    return result


def points_to_self(url, namespace, label):
    host = urlparse(url).hostname.rstrip(".")
    domain = f"{label}.{namespace}"
    prefix = label + ("_nl" if namespace == "nodeloc" else "")
    return host in {domain, domain + ".lezi.chat", prefix + ".nloc.cc"}


def valid_record_url(url):
    """记录 URL 只允许 http/https，且能安全放进 Location 头。

    拒绝 javascript:/data: 等 scheme、控制字符/空格/反斜杠（防响应头
    注入与浏览器解析歧义）、非 ASCII（中文域名请用 punycode、路径请
    百分号编码）、带账号密码的 URL（钓鱼面）、超长 URL。
    """
    if not url or len(url) > MAX_URL_LEN:
        return False
    if any(ord(c) < 0x21 or ord(c) > 0x7E for c in url):
        return False
    if any(c in url for c in '\\"<>{}|^`'):
        return False
    try:
        parts = urlparse(url)
        _ = parts.port  # 端口非法时抛 ValueError
    except ValueError:
        return False
    if parts.scheme not in ("http", "https"):
        return False
    if not parts.hostname:
        return False
    if parts.username is not None or parts.password is not None:
        return False
    return True


# ----------------------------------------------------------------------
# 页面
# ----------------------------------------------------------------------

def esc(value):
    return html.escape(str(value), quote=True)


def fmt_time(ts):
    return datetime.fromtimestamp(ts, CST).strftime("%Y-%m-%d %H:%M") + " (UTC+8)"


def fmt_nloc(wei):
    whole, frac = divmod(wei, 10 ** 18)
    if not frac:
        return f"{whole:,}"
    return f"{whole:,}." + f"{frac:018d}".rstrip("0")


PAGE_STYLE = """
:root{color-scheme:dark;--mint:#6de2c3;--line:#29413f}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;color:#eef5f2;
 font:16px/1.7 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
 background:radial-gradient(ellipse at 50% 0,#12352f,transparent 65%),#0b1116}
main{width:min(610px,calc(100% - 32px));padding:35px 0}
header,footer{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}
header{margin-bottom:20px;font-size:14px}
.brand{display:flex;align-items:center;gap:10px;font-size:22px;color:#eef5f2;font-weight:750;letter-spacing:-.04em}
.card{background:linear-gradient(135deg,#162b2e,#111b22 64%);border:1px solid var(--line);
 border-radius:20px;padding:clamp(20px,5vw,38px);box-shadow:0 24px 70px #0003}
.label{display:flex;gap:10px;align-items:center;font:600 12px ui-monospace,monospace;color:var(--mint);letter-spacing:.12em}
.label:before{content:"";background:var(--mint);border-radius:50%;width:8px;height:8px;box-shadow:0 0 12px #6de2c390}
h1{margin:16px 0 8px;font-size:clamp(27px,6vw,39px);line-height:1.18;letter-spacing:-.035em;overflow-wrap:anywhere}
.sub{margin:0 0 20px;color:#c3d4d6}
.row{overflow-wrap:anywhere;padding:10px 0;border-top:1px solid var(--line)}
.note,.k,footer{color:#9dafb6;font-size:14px}
.mono{font:14px/1.6 ui-monospace,Consolas,monospace}
a{color:var(--mint);text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:4px}
a:focus-visible{outline:2px solid #ffb260;outline-offset:4px}
.btn{display:inline-flex;align-items:center;gap:16px;margin-top:10px;border-radius:10px;color:#0b2922;
 padding:11px 20px;font-weight:650;background:var(--mint)}
.btn:after{content:"→"}
.btn:hover{text-decoration:none;background:#a6f3dd}
footer{margin-top:20px;font-size:13px}
@media(prefers-reduced-motion:no-preference){
 @keyframes arrive{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:none}}
 .card{animation:arrive .38s ease-out}
 .btn:after{transition:transform .22s ease}
 .btn:hover:after{transform:translateX(4px)}
}
"""


def page(title, body):
    return f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#0b1116">
<title>{esc(title)} · NodeLoc 域名</title>
<style>{PAGE_STYLE}</style></head><body><main>
<header><a class="brand" href="https://nloc.cc/"><img src="https://nloc.cc/icon.svg" width="34" height="34" alt="">NodeLoc</a>
<a href="{esc(NAMES_URL)}">域名服务 ↗</a></header>
<div class="card"><div class="label">NODELOC / 域名网关</div>{body}</div>
<footer><span>NodeLoc 社区实验链</span><a href="{esc(EXPLORER_URL)}">区块浏览器 ↗</a></footer>
</main></body></html>"""


def names_button(text, label=None):
    url = NAMES_URL
    if label:
        parts = urlparse(url)
        args = [(k, v) for k, v in parse_qsl(parts.query, keep_blank_values=True) if k != "name"]
        url = parts._replace(query=urlencode(args + [("name", label)])).geturl()
    return f'<a class="btn" href="{esc(url)}">{esc(text)}</a>'


def holder_row(holder):
    return (f'<div class="row"><span class="k">持有者：</span>'
            f'<a class="mono" href="{esc(EXPLORER_URL)}/address/{esc(holder)}">'
            f'{esc(holder)}</a></div>')


def status_page(namespace, label, info):
    """已注册无记录 / 未认领 / 未注册 / 已过期 的状态页（200）。"""
    domain = f"{label}.{namespace}"
    holder = info["holder"]
    expiry = info["expiry"]
    now = int(time.time())
    if holder != ZERO_ADDRESS:
        rows = holder_row(holder)
        if namespace == "loc" and expiry:
            days = max(0, (expiry - now) // 86400)
            rows += (f'<div class="row"><span class="k">到期时间：</span>'
                     f'{esc(fmt_time(expiry))}（还剩约 {days} 天）</div>')
        elif namespace == "nodeloc":
            rows += '<div class="row"><span class="k">有效期：</span>永久（身份名不续费）</div>'
        if not RESOLVER_ADDRESS:
            note = "本网关未启用解析合约，无法跳转，请联系网关管理员。"
        elif info["record_invalid"]:
            note = ("跳转地址无效或指向自身，"
                    "网关已忽略该记录。")
        else:
            note = "域名主人尚未设置主页链接（或解析记录尚未生效）。"
        body = (f"<h1>{esc(domain)}</h1>"
                f'<p class="sub">这个域名已在 NodeLoc 链上注册。</p>'
                f"{rows}<p class=\"note\">{esc(note)}</p>"
                + names_button("去设置主页链接", domain))
    elif namespace == "nodeloc":
        body = (f"<h1>{esc(domain)}</h1>"
                f'<p class="sub">这个身份名尚未被认领。</p>'
                f'<p class="note">.nodeloc 是身份名，按 NodeLoc 论坛用户名'
                f"一对一分配、本人免费认领，不能抢注他人的用户名。"
                f"如果你就是 {esc(label)} 本人，可以去域名管理页认领。</p>"
                + names_button("去认领身份名", domain))
    else:
        price = fmt_nloc(info["price_wei"]) if info["price_wei"] is not None else "?"
        if expiry and expiry <= now:
            head = "这个域名已过期，可以重新注册。"
            rows = (f'<div class="row"><span class="k">原到期时间：</span>'
                    f'{esc(fmt_time(expiry))}</div>')
        else:
            head = "这个域名尚未注册。"
            rows = ""
        body = (f"<h1>{esc(domain)}</h1>"
                f'<p class="sub">{esc(head)}</p>{rows}'
                f'<div class="row"><span class="k">注册价格：</span>'
                f'{esc(price)} NLOC / 年</div>'
                f'<p class="note">.loc 先到先得，注册后可设置主页链接，'
                f"访问本页会自动跳转到你的主页。</p>"
                + names_button("去注册域名", domain))
    return page(domain, body)


def info_page():
    """根域 / www 的网关说明页。"""
    body = ("<h1>nloc.cc</h1>"
            '<p class="sub">NodeLoc 链域名解析网关。</p>'
            '<div class="row">链上域名这样访问：</div>'
            '<div class="row mono">alice.loc → alice.nloc.cc</div>'
            '<div class="row mono">alice.nodeloc → alice_nl.nloc.cc</div>'
            '<p class="note">域名主人在链上设置主页链接后，访问对应地址'
            "会自动跳转；未设置或未注册时显示状态与注册引导。</p>"
            + names_button("去域名管理页"))
    return page("nloc.cc", body)


def error_page(title, heading, text, button_text=None):
    body = f"<h1>{esc(heading)}</h1><p class=\"sub\">{esc(text)}</p>"
    if button_text:
        body += names_button(button_text)
    return page(title, body)


# ----------------------------------------------------------------------
# HTTP 处理
# ----------------------------------------------------------------------

class Handler(BaseHTTPRequestHandler):
    server_version = "NodeLocGateway/1.0"
    sys_version = ""

    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.address_string(), fmt % args))

    def _send(self, code, body, content_type="text/html; charset=utf-8",
              extra_headers=None, cacheable=False):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(code)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cache-Control",
                         f"public, max-age={CACHE_TTL}" if cacheable else "no-store")
        for name, value in (extra_headers or {}).items():
            self.send_header(name, value)
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(data)
            except (BrokenPipeError, ConnectionResetError):
                pass

    def _method_not_allowed(self):
        self._send(405, error_page("方法不允许", "405",
                                   "本网关只支持 GET / HEAD 请求。"),
                   extra_headers={"Allow": "GET, HEAD"})

    do_POST = do_PUT = do_DELETE = do_PATCH = do_OPTIONS = _method_not_allowed

    def do_GET(self):
        self._handle()

    def do_HEAD(self):
        self._handle()

    def _handle(self):
        path = urlparse(self.path).path
        if path == "/healthz":
            self._send(200, "ok\n", content_type="text/plain; charset=utf-8")
            return

        host = (self.headers.get("Host") or "").strip().lower()
        host = host.split(":")[0].rstrip(".")
        if host in ROOT_HOSTS:
            self._send(200, info_page(), cacheable=True)
            return
        match = HOST_NL_RE.match(host)
        if match:
            label, namespace = match.group(1), "nodeloc"
        else:
            match = HOST_OLD_RE.match(host) or HOST_DIRECT_RE.match(host)
            if match:
                label, namespace = match.group(1), match.group(2)
            else:
                match = HOST_LOC_RE.match(host)
                if match:
                    label, namespace = match.group(1), "loc"
        if not match:
            self._send(404, error_page(
                "无法识别的域名", "无法识别的域名",
                "本网关只解析 alice.nloc.cc（alice.loc）/ "
                "alice_nl.nloc.cc（alice.nodeloc）形式的域名"
                "（alice 换成要访问的名字）。",
                button_text="去域名管理页"))
            return
        if (not LABEL_RE.match(label) or label.startswith("-")
                or label.endswith("-") or label in RESERVED):
            shown = label[:64]
            self._send(400, error_page(
                "域名不合法", f"{shown}.{namespace}",
                "域名不合法：名字须为 3-32 位小写字母、数字或连字符，"
                "不能以连字符开头或结尾，保留名不可用。",
                button_text="去域名管理页"))
            return

        try:
            info = lookup(namespace, label)
        except RpcError as e:
            sys.stderr.write(f"lookup {label}.{namespace} failed: {e}\n")
            self._send(502, error_page(
                "暂时无法解析", f"{label}.{namespace}",
                "暂时无法连接 NodeLoc 链节点查询这个域名，请稍后再试。"))
            return

        if info["record_url"]:
            target = info["record_url"]
            body = page(
                f"{label}.{namespace}",
                f"<h1>{esc(label)}.{esc(namespace)}</h1>"
                f'<p class="sub">正在跳转到域名主人设置的主页：</p>'
                f'<div class="row"><a href="{esc(target)}">{esc(target)}</a></div>'
                f'<p class="note">目标地址由域名主人在链上设置，'
                f"NodeLoc 网关不对其内容负责。</p>")
            # Cache only lookups. A second cache in the browser can double
            # the delay after saving a new target or transferring the name.
            self._send(302, body, extra_headers={"Location": target})
            return

        self._send(200, status_page(namespace, label, info))


def main():
    _check_config()
    server = ThreadingHTTPServer((BIND, PORT), Handler)
    server.daemon_threads = True
    print(f"nodeloc gateway listening on {BIND}:{PORT} "
          f"(rpc={RPC_URL}, registrar={REGISTRAR_ADDRESS}, "
          f"resolver={RESOLVER_ADDRESS or '未部署'})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
